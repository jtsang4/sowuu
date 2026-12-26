import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { AppState } from "../bridge.ts";
import { ExtensionPage, useExtensionUi } from "./extension-ui.tsx";
import { t } from "./i18n.ts";
import { List } from "./list.tsx";
import { Reader } from "./reader.tsx";
import { Settings } from "./settings.tsx";
import { Sidebar } from "./sidebar.tsx";
import { Button } from "./ui.tsx";
import { Welcome } from "./welcome.tsx";

/** Where the user is. Extension pages and settings take the place of list and reader. */
export type View =
  | { name: "browse"; prefix: string; uri: string | null }
  | { name: "page"; id: string }
  | { name: "settings"; section: SettingsSection };
export type SettingsSection = "sources" | "extensions" | "sync" | "device";

export function App() {
  const { data: state } = useQuery<AppState>({
    queryKey: ["app"],
    queryFn: () => window.sowuu.state(),
  });
  if (!state || state.phase === "starting") return <div className="drag h-full" />;
  if (state.phase === "new") return <Welcome root={state.defaultRoot} name={state.defaultName} />;
  if (state.phase === "failed") {
    return (
      <div className="drag flex h-full flex-col items-center justify-center gap-3 px-10 text-center">
        <h1 className="text-[17px] font-semibold">{t("Sowuu could not start")}</h1>
        <p className="no-drag max-w-lg text-muted select-text">{state.message}</p>
        <Button onClick={() => location.reload()}>{t("Try again")}</Button>
      </div>
    );
  }
  return <Workspace />;
}

function Workspace() {
  const [history, setHistory] = useState<{ stack: View[]; at: number }>({
    stack: [{ name: "browse", prefix: "", uri: null }],
    at: 0,
  });
  const view = history.stack[history.at] as View;
  const go = (next: View) =>
    setHistory(({ stack, at }) => {
      const kept = stack.slice(0, at + 1).slice(-50);
      return { stack: [...kept, next], at: kept.length };
    });
  const move = (by: number) =>
    setHistory((h) => ({ ...h, at: Math.min(h.stack.length - 1, Math.max(0, h.at + by)) }));
  const ui = useExtensionUi();

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey)) return;
      if (event.key === "[") move(-1);
      if (event.key === "]") move(1);
      if (event.key === ",") go({ name: "settings", section: "sources" });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const open = (uri: string) => {
    const path = uri.replace(/^sowuu:\/\//, "").replace(/#.*$/, "");
    const current = view.name === "browse" ? view.prefix : null;
    const inside = current !== null && (current === "" || path.startsWith(`${current}/`));
    const prefix = inside ? current : path.split("/").slice(0, 2).join("/");
    go({ name: "browse", prefix, uri: `sowuu://${path}` });
  };

  return (
    <div className="flex h-full">
      <Sidebar
        view={view}
        go={go}
        pages={ui.pages}
        back={history.at > 0 ? () => move(-1) : null}
        forward={history.at < history.stack.length - 1 ? () => move(1) : null}
      />
      {view.name === "browse" && (
        <>
          <List view={view} go={go} />
          <Reader key={view.uri} uri={view.uri} open={open} viewers={ui.viewers} />
        </>
      )}
      {view.name === "page" && <ExtensionPage id={view.id} pages={ui.pages} open={open} />}
      {view.name === "settings" && <Settings section={view.section} go={go} open={open} />}
    </div>
  );
}
