import type { Json, Values } from "@sowuu/sdk";
import type { ActionInfo } from "@sowuu/core/extensions/protocol";
import type { Client } from "@sowuu/core/ipc";
import { Copy, Ellipsis, FileText, Image } from "lucide-react";
import { useState } from "react";
import { call, useCore, useTask } from "./core.ts";
import { Guard, useHost } from "./extension-ui.tsx";
import type { Viewer } from "./extension-ui.tsx";
import { ago, fileSize, fullDate, t } from "./i18n.ts";
import { Markdown } from "./markdown.tsx";
import { Button, cx, Dialog, FieldsForm, IconButton, inputStyle, Menu, toast } from "./ui.tsx";

type Resource = NonNullable<Awaited<ReturnType<Client["read"]>>>;

const HIDDEN = new Set(["title", "type", "uri"]);
const IMAGE = /\.(png|jpe?g|gif|webp|avif|svg)$/i;

export function Reader(props: {
  uri: string | null;
  open: (uri: string) => void;
  viewers: Viewer[];
}) {
  const { uri } = props;
  const { data: resource, isFetched } = useCore(
    "read",
    { uri: uri ?? "" },
    { enabled: uri !== null },
  );
  if (!uri || !resource) {
    return (
      <main className="drag flex min-w-0 flex-1 items-center justify-center text-faint">
        {uri && isFetched ? t("This no longer exists") : ""}
      </main>
    );
  }
  return <Page {...props} resource={resource} />;
}

function Page(props: { resource: Resource; open: (uri: string) => void; viewers: Viewer[] }) {
  const { resource, open } = props;
  const { uri } = resource;
  const [editing, setEditing] = useState(false);
  const [history, setHistory] = useState(false);
  const [asking, setAsking] = useState<string | null>(null);
  const host = useHost(open);
  const types = useCore("types").data ?? [];
  const type = types.find((x) => resource.type === x.id || resource.type.startsWith(`${x.id}/`));
  const actions = Object.entries(type?.actions ?? {});
  const act = useTask(
    ({ action, input }: { action: string; input?: Values }) =>
      call("act", { target: uri, action, input, actor: "desktop" }),
    ({ message, tentative }) => {
      setAsking(null);
      if (tentative) toast(t("Offline. Another device may have been first."));
      else if (message) toast(t(message));
    },
  );
  const restore = useTask(() =>
    call("restore", { uri, revision: resource.revision, actor: "desktop" }),
  );
  const remove = useTask(
    () => call("remove", { uri, actor: "desktop" }),
    () => toast(t("Deleted"), "info", () => restore.mutate()),
  );
  const viewer = props.viewers.find((v) => isIn(resource.type, v.type));
  // The title stands above the text, so the heading it came from is not shown again.
  const [, heading] = /^\s*#[ \t]+(.+?)[ \t#]*(?:\n|$)/.exec(resource.body) ?? [];
  const text = heading === resource.title ? resource.body.replace(/^\s*#.*\n?/, "") : resource.body;
  const markdown = <Markdown text={text} uri={uri} open={open} />;
  const files = resource.files.filter((f) => f.path !== "index.md");
  const run = (name: string, action: ActionInfo) =>
    action.input ? setAsking(name) : act.mutate({ action: name });

  return (
    <main className="flex min-w-0 flex-1 flex-col">
      <header className="drag flex h-13 shrink-0 items-center justify-end gap-1.5 px-4">
        <button
          type="button"
          title={t("Copy address")}
          onClick={() => {
            void window.sowuu.copy(uri);
            toast(t("Address copied"));
          }}
          className="no-drag mr-auto flex h-7 min-w-0 items-center gap-1.5 rounded-md px-2 font-mono text-[11.5px] text-muted hover:bg-hover"
        >
          <span className="truncate">{uri.slice("sowuu://".length)}</span>
          <Copy size={12} className="shrink-0" />
        </button>
        {actions.slice(0, 3).map(([name, action]) => (
          <Button
            key={name}
            title={action.description && t(action.description)}
            disabled={act.isPending}
            onClick={() => run(name, action)}
          >
            {t(action.title)}
          </Button>
        ))}
        <Menu
          trigger={
            <IconButton label={t("More")}>
              <Ellipsis size={16} />
            </IconButton>
          }
          items={[
            ...actions.slice(3).map(([name, action]) => ({
              label: t(action.title),
              onSelect: () => run(name, action),
            })),
            ...(resource.kind === "authored"
              ? [{ label: t("Edit text"), onSelect: () => setEditing(true) }]
              : []),
            { label: t("Versions"), onSelect: () => setHistory(true) },
            { label: t("Show files"), onSelect: () => void window.sowuu.openPath(resource.dir) },
            { label: t("Delete"), danger: true, onSelect: () => remove.mutate() },
          ]}
        />
      </header>
      <article className="min-h-0 flex-1 overflow-y-auto px-10 pt-3 pb-16">
        <div className="mx-auto max-w-[44rem]">
          <h1 className="text-[22px] leading-snug font-semibold tracking-tight text-balance select-text">
            {resource.title}
          </h1>
          <Meta resource={resource} open={open} />
          {resource.conflicts.length > 0 && <Conflicts resource={resource} />}
          <div className="mt-6">
            {editing ? (
              <Editor resource={resource} onClose={() => setEditing(false)} />
            ) : viewer ? (
              <Guard fallback={markdown}>
                <viewer.component host={host} resource={resource} fallback={markdown} />
              </Guard>
            ) : (
              markdown
            )}
          </div>
          {files.length > 0 && <Files resource={resource} files={files} open={open} />}
          {resource.backlinks.length > 0 && (
            <Section title={t("Referred to by")}>
              {resource.backlinks.map((link) => (
                <button
                  key={link.uri}
                  type="button"
                  onClick={() => open(link.uri)}
                  className="block w-full truncate rounded-md px-2 py-1 text-left hover:bg-hover"
                >
                  {link.title}
                </button>
              ))}
            </Section>
          )}
        </div>
      </article>
      <Dialog
        open={asking !== null}
        onClose={() => setAsking(null)}
        title={t(type?.actions[asking ?? ""]?.title ?? "")}
      >
        {asking && type?.actions[asking]?.input && (
          <FieldsForm
            fields={type.actions[asking].input}
            initial={
              asking === "edit"
                ? { ...resource.meta, title: resource.title, description: resource.body.trim() }
                : undefined
            }
            submit={t("Save")}
            busy={act.isPending}
            onSubmit={(input) => act.mutate({ action: asking, input })}
          />
        )}
      </Dialog>
      <Dialog open={history} onClose={() => setHistory(false)} title={t("Versions")} wide>
        <History uri={uri} onRestored={() => setHistory(false)} />
      </Dialog>
    </main>
  );
}

const isIn = (type: string, prefix: string) => type === prefix || type.startsWith(`${prefix}/`);

function Meta({ resource, open }: { resource: Resource; open: (uri: string) => void }) {
  const entries = Object.entries(resource.meta).filter(
    ([key, value]) => !HIDDEN.has(key) && value !== null && value !== "",
  );
  const pulled = resource.origin?.source;
  return (
    <dl className="mt-3 grid grid-cols-[max-content_1fr] gap-x-5 gap-y-1 text-muted">
      {entries.map(([key, value]) => (
        <div key={key} className="contents">
          <dt>{t(key.charAt(0).toUpperCase() + key.slice(1))}</dt>
          <dd className="min-w-0 truncate text-ink select-text">
            <MetaValue value={value} open={open} />
          </dd>
        </div>
      ))}
      {pulled && (
        <div className="contents">
          <dt>{t("Source")}</dt>
          <dd>
            {resource.origin?.goneUpstream
              ? t("No longer exists at the source")
              : t("Pulled, read-only")}
          </dd>
        </div>
      )}
    </dl>
  );
}

function MetaValue({ value, open }: { value: Json; open: (uri: string) => void }) {
  if (Array.isArray(value)) {
    return value.map((item, i) => (
      <span key={i}>
        {i > 0 && ", "}
        <MetaValue value={item} open={open} />
      </span>
    ));
  }
  const text = typeof value === "string" ? value : JSON.stringify(value);
  if (text.startsWith("sowuu://")) return <ResourceLink uri={text} open={open} />;
  if (/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(text)) return fullDate(Date.parse(text));
  return t(text);
}

function ResourceLink({ uri, open }: { uri: string; open: (uri: string) => void }) {
  const title = useCore("read", { uri }).data?.title;
  return (
    <button type="button" className="text-accent hover:underline" onClick={() => open(uri)}>
      {title ?? uri}
    </button>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-10">
      <h2 className="mb-1.5 font-medium text-muted">{title}</h2>
      <div className="-mx-2">{children}</div>
    </section>
  );
}

function Files(props: {
  resource: Resource;
  files: Resource["files"];
  open: (uri: string) => void;
}) {
  const { resource, files } = props;
  const notes = files.filter((f) => /^notes\/.*\.md$/.test(f.path));
  const others = files.filter((f) => !notes.includes(f));
  return (
    <>
      {notes.length > 0 && (
        <Section title={t("Notes")}>
          {notes.map((note) => (
            <Note key={note.path} resource={resource} file={note.path} open={props.open} />
          ))}
        </Section>
      )}
      {others.length > 0 && (
        <Section title={t("Files")}>
          {others.map(({ path, size }) => (
            <button
              key={path}
              type="button"
              onClick={() => void window.sowuu.openPath(`${resource.dir}/${path}`)}
              className="flex w-full items-center gap-2.5 rounded-md px-2 py-1 text-left hover:bg-hover"
            >
              {IMAGE.test(path) ? (
                <Image size={14} className="text-faint" />
              ) : (
                <FileText size={14} className="text-faint" />
              )}
              <span className="truncate">{path}</span>
              <span className="ml-auto shrink-0 text-[11.5px] text-faint tabular-nums">
                {fileSize(size)}
              </span>
            </button>
          ))}
        </Section>
      )}
    </>
  );
}

function Note(props: { resource: Resource; file: string; open: (uri: string) => void }) {
  const { uri, revision } = props.resource;
  const text = useCore("readRevision", { uri, revision, file: props.file }).data;
  if (!text) return null;
  const [, head = "", body = text] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text) ?? [];
  const field = (name: string) => new RegExp(`^${name}: "?(.*?)"?$`, "m").exec(head)?.[1];
  const time = Date.parse(field("time") ?? "");
  return (
    <div className="border-l-2 border-line py-1 pl-4 not-first:mt-4">
      <p className="mb-1 text-[11.5px] text-muted">
        {[field("author"), Number.isNaN(time) ? "" : ago(time)].filter(Boolean).join(" · ")}
      </p>
      <Markdown text={body} uri={uri} open={props.open} />
    </div>
  );
}

function Editor({ resource, onClose }: { resource: Resource; onClose: () => void }) {
  const { uri, revision } = resource;
  // The version the user started from. A change from elsewhere must not be overwritten silently.
  const [base] = useState(revision);
  const { data: original } = useCore("readRevision", { uri, revision: base });
  const [text, setText] = useState<string | null>(null);
  const save = useTask(async () => {
    if (revision !== base)
      throw new Error(t("It changed meanwhile. Copy your text and edit again."));
    await call("write", { uri, files: { "index.md": text ?? "" }, actor: "desktop" });
  }, onClose);
  return (
    <div>
      <textarea
        autoFocus
        value={text ?? original ?? ""}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && (e.key === "s" || e.key === "Enter")) save.mutate();
          if (e.key === "Escape" && text === null) onClose();
        }}
        className={cx(
          inputStyle,
          "min-h-[55vh] resize-y px-4 py-3 font-mono text-[13px] leading-relaxed",
        )}
      />
      <div className="mt-3 flex justify-end gap-2">
        <Button onClick={onClose}>{t("Cancel")}</Button>
        <Button
          kind="primary"
          disabled={text === null || save.isPending}
          onClick={() => save.mutate()}
        >
          {t("Save")}
        </Button>
      </div>
    </div>
  );
}

function Conflicts({ resource }: { resource: Resource }) {
  const { uri } = resource;
  const resolve = useTask((request: { conflict: string; use: "current" | "copy" }) =>
    call("resolve", { uri, ...request, actor: "desktop" }),
  );
  return resource.conflicts.map((conflict) => (
    <section key={conflict.id} className="mt-5 rounded-lg bg-warn-soft px-4 py-3.5">
      <h2 className="font-semibold text-warn">
        {t("{device} changed this at the same time", { device: conflict.device })}
      </h2>
      <p className="mt-0.5 text-muted">
        {t("Both versions were kept. Choose one, or merge the files yourself and delete the copy.")}
      </p>
      {conflict.files.map((file) => (
        <Compare
          key={file}
          uri={uri}
          revision={resource.revision}
          conflict={conflict.id}
          file={file}
        />
      ))}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button onClick={() => resolve.mutate({ conflict: conflict.id, use: "current" })}>
          {t("Keep the current version")}
        </Button>
        <Button onClick={() => resolve.mutate({ conflict: conflict.id, use: "copy" })}>
          {t("Use the version from {device}", { device: conflict.device })}
        </Button>
        <Button onClick={() => void window.sowuu.openPath(conflict.dir)}>{t("Show files")}</Button>
      </div>
    </section>
  ));
}

/** The lines that differ with two lines around them. `…` stands for what is left out. */
function aroundChanges(lines: string[], shared: Set<string>) {
  const changed = lines.map((line) => !shared.has(line));
  const shown = lines.map((_, i) => changed.slice(Math.max(0, i - 2), i + 3).includes(true));
  return lines.flatMap((line, at) => {
    if (shown[at]) return [{ line, at, changed: changed[at] }];
    return shown[at - 1] || at === 0 ? [{ line: "…", at, changed: false }] : [];
  });
}

function Compare(props: { uri: string; revision: string; conflict: string; file: string }) {
  const { uri, file, revision } = props;
  const current = useCore("readRevision", { uri, revision, file }).data;
  const other = useCore("readConflict", { uri, conflict: props.conflict, file }).data;
  if (IMAGE.test(file) || current == null || other == null || current.includes("\0")) {
    return <p className="mt-3 font-mono text-[12px]">{file}</p>;
  }
  const [left, right] = [current.split("\n"), other.split("\n")];
  const [inLeft, inRight] = [new Set(left), new Set(right)];
  const column = (title: string, lines: string[], shared: Set<string>) => (
    <div className="min-w-0 flex-1">
      <p className="mb-1 text-[11.5px] text-muted">{title}</p>
      <pre className="max-h-72 overflow-auto rounded-md bg-paper px-3 py-2 font-mono text-[12px] leading-relaxed whitespace-pre-wrap select-text">
        {aroundChanges(lines, shared).map(({ line, at, changed }) => (
          <span key={at} className={cx("block min-h-[1lh]", changed && "bg-accent/15")}>
            {line}
          </span>
        ))}
      </pre>
    </div>
  );
  return (
    <div className="mt-3 flex gap-3">
      {column(t("Current"), left, inRight)}
      {column(t("Other version"), right, inLeft)}
    </div>
  );
}

function History({ uri, onRestored }: { uri: string; onRestored: () => void }) {
  const versions = useCore("history", { uri }).data ?? [];
  const devices = useCore("devices", {}).data ?? [];
  const [chosen, setChosen] = useState<string | null>(null);
  const selected = versions.find((v) => v.id === chosen) ?? versions[0];
  const text = useCore(
    "readRevision",
    { uri, revision: selected?.id ?? "" },
    { enabled: selected !== undefined && !selected.deleted },
  ).data;
  const restore = useTask(
    () => call("restore", { uri, revision: selected!.id, actor: "desktop" }),
    onRestored,
  );
  return (
    <div className="flex h-[60vh] gap-5">
      <ol className="w-56 shrink-0 overflow-y-auto">
        {versions.map((version) => (
          <li key={version.id}>
            <button
              type="button"
              onClick={() => setChosen(version.id)}
              className={cx(
                "block w-full rounded-md px-2.5 py-1.5 text-left",
                version.id === selected?.id ? "bg-select" : "hover:bg-hover",
              )}
            >
              <span className="block tabular-nums">{fullDate(version.time)}</span>
              <span className="block truncate text-[11.5px] text-muted">
                {[
                  version.deleted ? t("Deleted") : version.actor,
                  devices.find((d) => d.id === version.device)?.name,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </button>
          </li>
        ))}
      </ol>
      <div className="flex min-w-0 flex-1 flex-col">
        <pre className="min-h-0 flex-1 overflow-auto rounded-lg bg-side px-4 py-3 font-mono text-[12px] leading-relaxed whitespace-pre-wrap select-text">
          {selected?.deleted ? "" : (text ?? t("This version's text is not on this device"))}
        </pre>
        <div className="mt-3 flex justify-end">
          <Button
            kind="primary"
            disabled={
              !selected || selected === versions[0] || selected.deleted || !selected.available
            }
            onClick={() => restore.mutate()}
          >
            {t("Restore this version")}
          </Button>
        </div>
      </div>
    </div>
  );
}
