import type { ResourceSummary } from "@sowuu/sdk";
import { Plus, Search } from "lucide-react";
import { useDeferredValue, useEffect, useRef, useState } from "react";
import type { View } from "./app.tsx";
import { call, useCore, useTask } from "./core.ts";
import { shortDate, t } from "./i18n.ts";
import { Button, cx, Dialog, FieldsForm, IconButton } from "./ui.tsx";

type Browse = View & { name: "browse" };
type Row = ResourceSummary & { snippet?: string };

const PAGE = 300;

export function List({ view, go }: { view: Browse; go: (view: View) => void }) {
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const words = useDeferredValue(query.trim());
  const input = useRef<HTMLInputElement>(null);
  const { prefix } = view;
  const listed = useCore("list", { prefix, limit }, { enabled: words === "" });
  const found = useCore("search", { query: words, prefix, limit: 100 }, { enabled: words !== "" });
  const rows: Row[] | undefined = words === "" ? listed.data : found.data;
  useEffect(() => setLimit(PAGE), [prefix]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === "f") input.current?.select();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const select = (uri: string) => go({ ...view, uri });
  const step = (by: number) => {
    const at = rows?.findIndex((r) => r.uri === view.uri) ?? -1;
    const next = rows?.[Math.max(0, at + by)];
    if (!next) return;
    select(next.uri);
    document.getElementById(next.uri)?.scrollIntoView({ block: "nearest" });
  };

  return (
    <section className="flex w-80 shrink-0 flex-col border-r border-line">
      <div className="drag flex h-13 shrink-0 items-center gap-1 px-3">
        <label className="no-drag flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md bg-side px-2.5 text-faint focus-within:ring-1 focus-within:ring-accent">
          <Search size={14} className="shrink-0" />
          <input
            ref={input}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setQuery("");
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                step(e.key === "ArrowDown" ? 1 : -1);
              }
            }}
            placeholder={t("Search")}
            aria-label={t("Search")}
            className="w-full bg-transparent text-ink outline-none select-text placeholder:text-faint"
          />
        </label>
        <Create prefix={prefix} open={select} />
      </div>
      <div
        className="min-h-0 flex-1 overflow-y-auto px-2 pb-3 outline-none"
        tabIndex={0}
        role="listbox"
        aria-label={t("Resources")}
        onKeyDown={(e) => {
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
          e.preventDefault();
          step(e.key === "ArrowDown" ? 1 : -1);
        }}
      >
        {rows?.map((row) => (
          <Entry
            key={row.uri}
            row={row}
            words={words}
            selected={row.uri === view.uri}
            onClick={() => select(row.uri)}
          />
        ))}
        {rows?.length === 0 && <Empty searching={words !== ""} all={prefix === ""} go={go} />}
        {words === "" && rows?.length === limit && (
          <div className="p-3 text-center">
            <Button onClick={() => setLimit((n) => n + PAGE * 2)}>{t("Show more")}</Button>
          </div>
        )}
      </div>
    </section>
  );
}

function Empty(props: { searching: boolean; all: boolean; go: (view: View) => void }) {
  if (props.searching || !props.all) {
    return <p className="px-3 py-8 text-center text-muted">{t("Nothing here")}</p>;
  }
  return (
    <div className="space-y-3 px-3 py-8 text-muted">
      <p>
        {t("Your context is empty. Start with the conversations you already have with agents.")}
      </p>
      <Button onClick={() => props.go({ name: "settings", section: "sources" })}>
        {t("Choose sources")}
      </Button>
    </div>
  );
}

function Entry(props: { row: Row; words: string; selected: boolean; onClick: () => void }) {
  const { row, selected } = props;
  const details = [row.meta.status, row.meta.assignee, row.meta.agent].filter(
    (value) => typeof value === "string" && value !== "",
  );
  return (
    <button
      id={row.uri}
      type="button"
      role="option"
      aria-selected={selected}
      tabIndex={-1}
      onClick={props.onClick}
      style={{ contentVisibility: "auto", containIntrinsicSize: "auto 56px" }}
      className={cx(
        "block w-full rounded-lg px-3 py-2 text-left",
        selected ? "bg-select" : "hover:bg-hover",
      )}
    >
      <span className="line-clamp-2 leading-snug font-medium">{row.title}</span>
      {row.snippet && props.words && (
        <span className="mt-0.5 line-clamp-2 text-[12px] text-muted">
          <Highlight text={row.snippet} words={props.words} />
        </span>
      )}
      <span className="mt-0.5 flex gap-2 text-[11.5px] text-muted">
        <span className="tabular-nums">{shortDate(row.updated)}</span>
        <span className="truncate">{details.map((d) => t(d as string)).join(" · ")}</span>
      </span>
    </button>
  );
}

function Highlight({ text, words }: { text: string; words: string }) {
  const terms = words.split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const parts = text.split(new RegExp(`(${terms.join("|")})`, "gi"));
  return parts.map((part, i) =>
    i % 2 === 1 ? (
      <mark key={i} className="rounded-xs bg-accent/20 text-ink">
        {part}
      </mark>
    ) : (
      part
    ),
  );
}

const NOTE = {
  id: "note",
  title: "Note",
  create: {
    input: {
      title: { type: "string", label: "Title", required: true },
      description: { type: "text", label: "Text" },
    },
  },
} as const;

/** Creates whatever the current type is, or a plain note. */
function Create({ prefix, open }: { prefix: string; open: (uri: string) => void }) {
  const [creating, setCreating] = useState(false);
  const types = useCore("types").data ?? [];
  const [space = "personal", id] = prefix.split("/");
  const type = types.find((candidate) => candidate.id === id && candidate.create);
  const { title, create } = type ?? NOTE;
  const save = useTask(
    async (input: Record<string, unknown>): Promise<{ uri: string }> => {
      if (type)
        return call("act", {
          target: `${space}/${type.id}`,
          action: "create",
          input: input as never,
          actor: "desktop",
        });
      const name = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) =>
        (b % 36).toString(36),
      );
      const text = `# ${String(input.title)}\n\n${(input.description as string | undefined) ?? ""}\n`;
      const uri = `sowuu://${space || "personal"}/note/${name.join("")}`;
      return call("write", { uri, files: { "index.md": text }, actor: "desktop" });
    },
    ({ uri }) => {
      setCreating(false);
      open(uri);
    },
  );
  const label = t("New {type}", { type: t(title) });
  return (
    <>
      <IconButton label={label} onClick={() => setCreating(true)}>
        <Plus size={16} />
      </IconButton>
      <Dialog open={creating} onClose={() => setCreating(false)} title={label}>
        <FieldsForm
          fields={create!.input}
          submit={t("Create")}
          busy={save.isPending}
          onSubmit={(input) => save.mutate(input)}
        />
      </Dialog>
    </>
  );
}
