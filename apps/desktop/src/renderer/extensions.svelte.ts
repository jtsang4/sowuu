import { toast } from "./toasts.svelte.ts";
import type { Mount, PageProps, UiContext, UiHost, UiSetup, ViewerProps } from "@sowuu/sdk/ui";
import { addTranslations, t } from "@sowuu/ui";
import { untrack } from "svelte";
import { call, live, onResourceChange } from "./core.svelte.ts";
import { navigation } from "./navigation.svelte.ts";

export interface Page {
  id: string;
  title: string;
  mount: Mount<PageProps>;
}
export interface Viewer {
  type: string;
  mount: Mount<ViewerProps>;
}
interface Loaded {
  build: string;
  pages: Page[];
  viewers: Viewer[];
}

export const host: UiHost = {
  list: (prefix) => call("list", { prefix, limit: 5000 }),
  read: (uri) => call("read", { uri }),
  async act(target, action, input = {}) {
    const result = await call("act", { target, action, input, actor: "desktop" });
    return { uri: result.uri, message: result.message ?? undefined };
  },
  open: navigation.open,
  toast: (text, kind) => toast(t(text), { kind }),
  onChange(prefix, callback) {
    const within = (uri: string) => {
      const path = uri.slice("sowuu://".length);
      return path.startsWith(`${prefix}/`) || path.includes(`/${prefix}/`);
    };
    return onResourceChange((uris) => uris.some(within) && callback());
  },
};

async function load(id: string, build: string): Promise<Loaded> {
  const code = await call("extensionUi", { id });
  const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
  const loaded: Loaded = { build, pages: [], viewers: [] };
  try {
    const module = (await import(/* @vite-ignore */ url)) as { default: UiSetup };
    const context: UiContext = {
      page: (page) => loaded.pages.push({ ...page, id: `${id}/${page.id}` }),
      viewer: (viewer) => loaded.viewers.push(viewer),
    };
    module.default(context);
  } finally {
    URL.revokeObjectURL(url);
  }
  return loaded;
}

/** Pages and viewers of the running extensions, loaded again whenever their code changes. */
class ExtensionUi {
  #loaded = $state.raw(new Map<string, Loaded>());
  readonly pages = $derived([...this.#loaded.values()].flatMap((x) => x.pages));
  readonly viewers = $derived([...this.#loaded.values()].flatMap((x) => x.viewers));

  follow(): void {
    const extensions = live("listExtensions");
    const wanted = $derived((extensions.data ?? []).filter((e) => e.hasUi));
    const translated = new Set<string>();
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
      const before = this.#loaded;
      const jobs = wanted.map(async ({ id, title, build }) => {
        const present = before.get(id);
        if (present?.build === build) return [id, present] as const;
        try {
          return [id, await load(id, build)] as const;
        } catch (error) {
          toast(`${t(title)}: ${(error as Error).message}`, { kind: "error" });
          const nothing: Loaded = { build, pages: [], viewers: [] };
          return [id, nothing] as const;
        }
      });
      void Promise.all(jobs).then((entries) => {
        const same =
          entries.length === before.size && entries.every(([k, v]) => before.get(k) === v);
        if (mine === turn && !same) this.#loaded = new Map(entries);
      });
    });
  }
}

export const extensionUi = new ExtensionUi();
