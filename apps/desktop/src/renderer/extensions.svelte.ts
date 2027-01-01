import { isWithin, linkPath, uriOf, URI_PREFIX } from "@sowuu/core/names";
import { toast } from "./toasts.svelte.ts";
import { NOT_RUNNING } from "@sowuu/core/messages";
import type { Values } from "@sowuu/sdk";
import type {
  Mount,
  PageProps,
  UiContext,
  UiHost,
  UiSetup,
  ViewerDefinition,
  ViewerProps,
} from "@sowuu/sdk/ui";
import { addTranslations, t } from "@sowuu/ui";
import { untrack } from "svelte";
import { call, live, onResourceChange, sayError } from "./core.svelte.ts";
import { navigation } from "./navigation.svelte.ts";
import { remove } from "./remove.ts";

export interface Page {
  id: string;
  extension: string;
  title: string;
  mount: Mount<PageProps>;
  host: UiHost;
}

/** A page about content of its extension is offered only once there is some. */
export function isPageUseful(
  { extension }: { extension: string },
  extensions: { id: string; owns: string[] }[] | undefined,
  groups: { path: string }[] | undefined,
): boolean {
  const owns = extensions?.find((e) => e.id === extension)?.owns ?? [];
  return (
    owns.length === 0 ||
    Boolean(
      groups?.some(({ path }) =>
        owns.some((own) => isWithin(path.slice(path.indexOf("/") + 1), own)),
      ),
    )
  );
}
export interface Viewer extends ViewerDefinition {
  extension: string;
  host: UiHost;
}
interface Loaded {
  id: string;
  /** Its code has a mistake, so pages and viewers are missing. */
  failed?: true;
  pages: Page[];
  viewers: Viewer[];
}

/** A viewer acts on the version it was given, even if a newer one has already arrived. */
export function viewerProps(
  { host }: Viewer,
  resource: ViewerProps["resource"],
  markdown: ViewerProps["markdown"],
  options: Pick<ViewerProps, "sourceRuns" | "onOverview" | "sourceDevice"> = {},
): ViewerProps {
  const { sourceRuns, onOverview, sourceDevice } = options;
  return {
    resource,
    markdown,
    sourceRuns,
    ...(onOverview && { onOverview }),
    ...(sourceDevice && { sourceDevice }),
    host: {
      ...host,
      act(target, action, input) {
        const path = target.startsWith(URI_PREFIX) ? linkPath(target) : target;
        const seen = path && resource.uri === uriOf(path) ? resource.revision : undefined;
        return act(target, action, input, seen);
      },
    },
  };
}

async function act(target: string, action: string, input: Values = {}, seen?: string) {
  try {
    const result = await call("act", { target, action, input, actor: "desktop", seen });
    if (result.tentative)
      return { uri: result.uri, message: t("Offline. Another device may have been first.") };
    return { uri: result.uri, message: result.message ?? undefined };
  } catch (error) {
    throw new Error(sayError((error as Error).message), { cause: error });
  }
}

/** What everything in the window can do with the content. */
export const content: Omit<UiHost, "settings"> = {
  list: async (prefix, options) => {
    const includeGone = options?.includeGone ?? false;
    const items = await call("list", { prefix, limit: 5000, includeGone });
    return includeGone ? items : items.filter((item) => !item.gone);
  },
  read: (uri) => call("read", { uri }),
  readFile: ({ uri, revision }, file) => call("readRevision", { uri, revision, file }),
  act,
  remove: (uri) => remove(uri),
  open: navigation.open,
  toast: (text, kind) => toast(sayError(text), { kind }),
  onChange(prefix, callback) {
    const within = (uri: string) => {
      const path = linkPath(uri) ?? "";
      return path.startsWith(`${prefix}/`) || path.includes(`/${prefix}/`);
    };
    return onResourceChange((uris) => uris.some(within) && callback());
  },
};

/** What the pages and viewers of one extension get. */
const hostFor = (id: string): UiHost => ({
  ...content,
  settings: {
    async get(name) {
      const extension = (await call("listExtensions")).find((e) => e.id === id);
      const { fields = {}, values = {} } = extension?.settings ?? {};
      if (!Object.hasOwn(fields, name)) throw new Error(`The manifest has no setting "${name}"`);
      return values[name];
    },
  },
});

async function load(id: string): Promise<Loaded> {
  const code = await call("extensionUi", { id });
  const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
  const loaded: Loaded = { id, pages: [], viewers: [] };
  try {
    const module = (await import(/* @vite-ignore */ url)) as { default: UiSetup };
    const host = hostFor(id);
    const context: UiContext = {
      page: (page) => loaded.pages.push({ ...page, id: `${id}/${page.id}`, extension: id, host }),
      viewer: (viewer) => loaded.viewers.push({ ...viewer, extension: id, host }),
    };
    module.default(context);
  } finally {
    URL.revokeObjectURL(url);
  }
  return loaded;
}

/** Pages and viewers of the running extensions, loaded again whenever their code changes. */
class ExtensionUi {
  #loaded = $state.raw<Loaded[]>([]);
  /** Those that have pages or viewers. Null until that is known. */
  #wanted = $state.raw<string[] | null>(null);
  /** Whether the pages and viewers of all extensions are there. */
  ready = $state(false);
  readonly pages = $derived(this.#loaded.flatMap((x) => x.pages));
  readonly viewers = $derived(this.#loaded.flatMap((x) => x.viewers));

  /** Whether all that an extension draws can be drawn. Until then, its content can be incomplete. */
  stateOf(id: string): "complete" | "loading" | "failed" {
    if (!this.#wanted) return "loading";
    if (!this.#wanted.includes(id)) return "complete";
    const loaded = this.#loaded.find((x) => x.id === id);
    return !loaded ? "loading" : loaded.failed ? "failed" : "complete";
  }

  follow(): void {
    const extensions = live("listExtensions");
    const wanted = $derived((extensions.data ?? []).filter((e) => e.hasUi));
    const translated = new Set<string>();
    /** By extension and build. A change of the status meanwhile must not start it again. */
    const loading = new Map<string, Promise<Loaded>>();
    let turn = 0;
    $effect.pre(() => {
      for (const { id, build, translations } of extensions.data ?? []) {
        const key = `${id}|${build}`;
        if (translated.has(key)) continue;
        translated.add(key);
        untrack(() => addTranslations(translations));
      }
    });
    $effect(() => {
      const mine = ++turn;
      if (extensions.data) this.#wanted = wanted.map(({ id }) => id);
      const keys = wanted.map(({ id, title, build }) => {
        const key = `${id}|${build}`;
        if (!loading.has(key)) {
          const job = load(id).catch((error: unknown): Loaded => {
            const { message } = error as Error;
            // The app starts the background process again, and then the window loads everything anew.
            if (message === NOT_RUNNING) console.warn(`${id}: ${message}`);
            else {
              console.error(error);
              toast(`${t(title)}: ${message}`, { kind: "error" });
            }
            return { id, failed: true, pages: [], viewers: [] };
          });
          loading.set(key, job);
        }
        return key;
      });
      for (const key of loading.keys()) if (!keys.includes(key)) loading.delete(key);
      void Promise.all(loading.values()).then((loaded) => {
        const same =
          loaded.length === this.#loaded.length && loaded.every((x, i) => x === this.#loaded[i]);
        if (mine !== turn) return;
        if (!same) this.#loaded = loaded;
        this.ready = extensions.data?.every((e) => e.state !== "starting") ?? false;
      });
    });
  }
}

export const extensionUi = new ExtensionUi();
