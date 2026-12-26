import { ChevronLeft, ChevronRight, Settings2 } from "lucide-react";
import type { ReactNode } from "react";
import type { View } from "./app.tsx";
import { useCore } from "./core.ts";
import type { Page } from "./extension-ui.tsx";
import { t } from "./i18n.ts";
import { cx, IconButton } from "./ui.tsx";

interface Group {
  prefix: string;
  label: string;
  count: number;
  children: Group[];
}

/** `agent-session` reads better as `Agent session`. */
const humanize = (segment: string) =>
  t(segment.charAt(0).toUpperCase() + segment.slice(1).replaceAll("-", " "));

function groupTypes(groups: { path: string; count: number }[], titles: Map<string, string>) {
  const top = new Map<string, Group>();
  for (const { path, count } of groups) {
    const [space, type, ...rest] = path.split("/") as [string, string, ...string[]];
    const prefix = `${space}/${type}`;
    const label = titles.has(type) ? t(titles.get(type) as string) : humanize(type);
    const group = top.get(prefix) ?? { prefix, label, count: 0, children: [] };
    top.set(prefix, group);
    group.count += count;
    if (rest.length > 0) {
      group.children.push({ prefix: path, label: rest.join(" / "), count, children: [] });
    }
  }
  return [...top.values()];
}

export function Sidebar(props: {
  view: View;
  go: (view: View) => void;
  pages: Page[];
  back: (() => void) | null;
  forward: (() => void) | null;
}) {
  const { view, go } = props;
  const groups = useCore("groups").data ?? [];
  const types = useCore("types").data ?? [];
  const titles = new Map(types.map((type) => [type.id, type.title]));
  const selected = view.name === "browse" ? view.prefix : null;
  const browse = (prefix: string) => go({ name: "browse", prefix, uri: null });
  const mac = window.sowuu.platform === "darwin";
  return (
    <nav className="flex w-56 shrink-0 flex-col border-r border-line bg-side">
      <div className={cx("drag flex h-13 shrink-0 items-center justify-end px-2", mac && "pl-20")}>
        <IconButton label={t("Back")} disabled={!props.back} onClick={() => props.back?.()}>
          <ChevronLeft size={16} />
        </IconButton>
        <IconButton
          label={t("Forward")}
          disabled={!props.forward}
          onClick={() => props.forward?.()}
        >
          <ChevronRight size={16} />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-2 pb-4">
        {props.pages.length > 0 && (
          <div>
            {props.pages.map((page) => (
              <Item
                key={page.id}
                active={view.name === "page" && view.id === page.id}
                onClick={() => go({ name: "page", id: page.id })}
              >
                {t(page.title)}
              </Item>
            ))}
          </div>
        )}
        <div>
          <Item active={selected === ""} onClick={() => browse("")}>
            {t("Everything")}
          </Item>
          {groupTypes(groups, titles).map((group) => (
            <div key={group.prefix}>
              <Item
                active={selected === group.prefix}
                count={group.count}
                onClick={() => browse(group.prefix)}
              >
                {group.label}
              </Item>
              {group.children.map((child) => (
                <Item
                  key={child.prefix}
                  nested
                  active={selected === child.prefix}
                  count={child.count}
                  onClick={() => browse(child.prefix)}
                >
                  {child.label}
                </Item>
              ))}
            </div>
          ))}
        </div>
      </div>
      <Footer view={view} go={go} />
    </nav>
  );
}

function Item(props: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
  count?: number;
  nested?: boolean;
}) {
  return (
    <button
      type="button"
      aria-current={props.active}
      onClick={props.onClick}
      className={cx(
        "flex h-7 w-full items-center justify-between gap-2 rounded-md px-2.5 text-left transition-colors",
        props.nested && "pl-6 text-muted",
        props.active ? "bg-select text-ink" : "hover:bg-hover",
      )}
    >
      <span className="truncate">{props.children}</span>
      {props.count !== undefined && (
        <span className="text-[11px] text-faint tabular-nums">{props.count}</span>
      )}
    </button>
  );
}

/** One line that is quiet while all is well and says what is wrong otherwise. */
function Footer({ view, go }: { view: View; go: (view: View) => void }) {
  const status = useCore("status").data;
  const space = status?.spaces[0];
  const attention = (status?.conflicts.length ?? 0) + (status?.problems.length ?? 0);
  let text = t("Only on this device");
  let tone = "bg-faint";
  if (space) {
    tone = space.state === "offline" ? "bg-warn" : "bg-accent";
    text =
      space.state === "offline"
        ? t("Offline, {n} waiting", { n: space.unsent })
        : space.state === "syncing"
          ? t("Syncing…")
          : t("Synced");
  }
  if (attention > 0) [text, tone] = [t("Needs attention: {n}", { n: attention }), "bg-warn"];
  if (status?.paused) [text, tone] = [t("Paused"), "bg-danger"];
  return (
    <div className="flex h-11 shrink-0 items-center gap-1 border-t border-line px-2">
      <button
        type="button"
        onClick={() => go({ name: "settings", section: "sync" })}
        className="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-md px-2.5 text-left text-muted hover:bg-hover"
      >
        <span className={cx("size-1.5 shrink-0 rounded-full", tone)} />
        <span className="truncate">{text}</span>
      </button>
      <IconButton
        label={t("Settings")}
        className={cx(view.name === "settings" && "bg-select text-ink")}
        onClick={() => go({ name: "settings", section: "sources" })}
      >
        <Settings2 size={15} />
      </IconButton>
    </div>
  );
}
