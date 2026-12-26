import type { Resource } from "@sowuu/sdk";
import type { UiContext, UiHost, UiSetup } from "@sowuu/sdk/ui";
import * as React from "react";
import * as ReactDom from "react-dom";
import * as JsxRuntime from "react/jsx-runtime";
import { call, onResourceChange, useCore } from "./core.ts";
import { t } from "./i18n.ts";
import { toast } from "./ui.tsx";

export interface Page {
  id: string;
  title: string;
  component: React.ComponentType<{ host: UiHost }>;
}
export interface Viewer {
  type: string;
  component: React.ComponentType<{ host: UiHost; resource: Resource; fallback: React.ReactNode }>;
}
interface Loaded {
  pages: Page[];
  viewers: Viewer[];
}

// Extensions are compiled to use the app's own React.
(globalThis as Record<string, unknown>).__sowuuShared = {
  react: React,
  "react-dom": ReactDom,
  "react/jsx-runtime": JsxRuntime,
};

async function load(id: string): Promise<Loaded> {
  const code = await call("extensionUi", { id });
  const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
  const pages: Page[] = [];
  const viewers: Viewer[] = [];
  try {
    const module = (await import(/* @vite-ignore */ url)) as { default: UiSetup };
    const context: UiContext = {
      page: (page) => pages.push({ ...page, id: `${id}/${page.id}` }),
      viewer: (viewer) => viewers.push(viewer),
    };
    module.default(context);
  } finally {
    URL.revokeObjectURL(url);
  }
  return { pages, viewers };
}

/** Loads the pages and viewers of running extensions, again whenever their code changes. */
export function useExtensionUi(): Loaded {
  const extensions = useCore("listExtensions").data;
  const wanted = (extensions ?? []).filter((e) => e.hasUi);
  const key = wanted.map((e) => `${e.id}@${e.build}`).join(" ");
  const [loaded, setLoaded] = React.useState<Loaded>({ pages: [], viewers: [] });
  React.useEffect(() => {
    let current = true;
    const jobs = wanted.map(async ({ id, title }) => {
      try {
        return await load(id);
      } catch (error) {
        toast(`${title}: ${(error as Error).message}`, "error");
        return { pages: [], viewers: [] };
      }
    });
    void Promise.all(jobs).then((parts) => {
      if (!current) return;
      setLoaded({
        pages: parts.flatMap((p) => p.pages),
        viewers: parts.flatMap((p) => p.viewers),
      });
    });
    return () => {
      current = false;
    };
    // `key` stands for `wanted`, which is a new array on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return loaded;
}

export function useHost(open: (uri: string) => void): UiHost {
  const latest = React.useRef(open);
  latest.current = open;
  return React.useMemo<UiHost>(
    () => ({
      list: (prefix) => call("list", { prefix, limit: 5000 }),
      read: (uri) => call("read", { uri }),
      async act(target, action, input = {}) {
        const result = await call("act", { target, action, input, actor: "desktop" });
        return { uri: result.uri, message: result.message ?? undefined };
      },
      open: (uri) => latest.current(uri),
      onChange(prefix, callback) {
        const within = (uri: string) => {
          const path = uri.slice("sowuu://".length);
          return path.startsWith(`${prefix}/`) || path.includes(`/${prefix}/`);
        };
        return onResourceChange((uris) => uris.some(within) && callback());
      },
    }),
    [],
  );
}

/** A mistake in one extension must not take the rest of the window with it. */
export class Guard extends React.Component<
  { children: React.ReactNode; fallback?: React.ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      this.props.fallback ?? (
        <p className="p-10 text-danger select-text">
          {t("This page failed: {message}", { message: this.state.error.message })}
        </p>
      )
    );
  }
}

export function ExtensionPage(props: { id: string; pages: Page[]; open: (uri: string) => void }) {
  const host = useHost(props.open);
  const page = props.pages.find((p) => p.id === props.id);
  if (!page) return <main className="drag flex-1" />;
  const { component: Component } = page;
  return (
    <main className="flex min-w-0 flex-1 flex-col">
      <header className="drag flex h-13 shrink-0 items-center px-6">
        <h1 className="text-[15px] font-semibold">{t(page.title)}</h1>
      </header>
      <div className="min-h-0 flex-1 overflow-auto">
        <Guard key={page.id}>
          <Component host={host} />
        </Guard>
      </div>
    </main>
  );
}
