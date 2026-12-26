import type { InstallPlan } from "@sowuu/core/extensions/manager";
import type { Client } from "@sowuu/core/ipc";
import { Copy } from "lucide-react";
import { useState } from "react";
import type { ReactNode } from "react";
import type { SettingsSection, View } from "./app.tsx";
import { call, useCore, useTask } from "./core.ts";
import { ago, t } from "./i18n.ts";
import {
  Button,
  ConfirmButton,
  cx,
  Dialog,
  FieldsForm,
  IconButton,
  inputStyle,
  Labeled,
  Switch,
  toast,
} from "./ui.tsx";

const SECTIONS: [SettingsSection, string][] = [
  ["sources", "Sources"],
  ["extensions", "Extensions"],
  ["sync", "Sync"],
  ["device", "This device"],
];

export function Settings(props: {
  section: SettingsSection;
  go: (view: View) => void;
  open: (uri: string) => void;
}) {
  const { section } = props;
  return (
    <main className="flex min-w-0 flex-1 flex-col">
      <header className="drag flex h-13 shrink-0 items-center gap-1 px-8" role="tablist">
        {SECTIONS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={id === section}
            onClick={() => props.go({ name: "settings", section: id })}
            className={cx(
              "no-drag h-7 rounded-md px-2.5",
              id === section ? "bg-select font-medium" : "text-muted hover:bg-hover",
            )}
          >
            {t(label)}
          </button>
        ))}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-10 pt-4 pb-16">
        <div className="max-w-2xl">
          {section === "sources" && <Sources />}
          {section === "extensions" && <Extensions />}
          {section === "sync" && <Sync open={props.open} />}
          {section === "device" && <Device />}
        </div>
      </div>
    </main>
  );
}

function Block(props: { title: string; hint?: string; action?: ReactNode; children?: ReactNode }) {
  return (
    <section className="not-first:mt-10">
      <div className="flex items-start justify-between gap-6">
        <div>
          <h2 className="text-[15px] font-semibold">{props.title}</h2>
          {props.hint && <p className="mt-0.5 max-w-lg text-muted">{props.hint}</p>}
        </div>
        {props.action}
      </div>
      <div className="mt-3">{props.children}</div>
    </section>
  );
}

function Row({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-center gap-4 border-t border-line py-3 last:border-b">
      {children}
    </div>
  );
}

function Text({
  title,
  detail,
  error,
}: {
  title: ReactNode;
  detail?: ReactNode;
  error?: string | null;
}) {
  return (
    <div className="min-w-0 flex-1">
      <div className="truncate font-medium">{title}</div>
      {detail && <div className="text-muted">{detail}</div>}
      {error && <div className="text-warn select-text">{error}</div>}
    </div>
  );
}

// Sources

type Source = Awaited<ReturnType<Client["sources"]>>[number];

function Sources() {
  const sources = useCore("sources").data ?? [];
  const subscriptions = useCore("listSubscriptions").data ?? [];
  const [adding, setAdding] = useState<Source | null>(null);
  const subscribe = useTask(
    (request: Parameters<Client["subscribe"]>[0]) => call("subscribe", request),
    () => setAdding(null),
  );
  const unsubscribe = useTask((id: string) => call("unsubscribe", { id }));
  const run = useTask((id: string) => call("runSubscription", { id }));
  const update = useTask((change: Parameters<Client["updateSubscription"]>[0]) =>
    call("updateSubscription", change),
  );
  const add = (source: Source) => {
    const needsInput = Object.values(source.params ?? {}).some((f) => f.required);
    if (needsInput) setAdding(source);
    else subscribe.mutate({ extension: source.extension, source: source.id });
  };
  const isOn = (s: Source) =>
    s.perDevice && subscriptions.some((x) => x.extension === s.extension && x.source === s.id);
  const available = sources.filter((s) => !isOn(s));
  return (
    <>
      <Block
        title={t("Active")}
        hint={t("Content arrives by itself and stays on this device. Extensions add more sources.")}
      >
        {subscriptions.map((s) => {
          const params = Object.entries(s.params)
            .filter(([, value]) => typeof value === "string")
            .map(([, value]) => value as string);
          const status = !s.enabled
            ? t("Paused")
            : !s.here
              ? t("Pulled by another device")
              : s.state.running
                ? t("Checking…")
                : s.state.lastRun
                  ? t("Checked {time}", { time: ago(s.state.lastRun) })
                  : t("Not checked yet");
          return (
            <Row key={s.id}>
              <Text
                title={[t(s.title), ...params].join(" · ")}
                detail={s.device === "*" ? `${status} · ${t("on each of your devices")}` : status}
                error={s.state.error}
              />
              {s.here && s.enabled && (
                <Button disabled={s.state.running} onClick={() => run.mutate(s.id)}>
                  {t("Check now")}
                </Button>
              )}
              {!s.here && (
                <Button onClick={() => update.mutate({ id: s.id, device: "here" })}>
                  {t("Pull here instead")}
                </Button>
              )}
              <Button onClick={() => unsubscribe.mutate(s.id)}>{t("Remove")}</Button>
              <Switch
                checked={s.enabled}
                label={t("Active")}
                onChange={(enabled) => update.mutate({ id: s.id, enabled })}
              />
            </Row>
          );
        })}
        {subscriptions.length === 0 && <p className="text-muted">{t("Nothing yet.")}</p>}
      </Block>
      {available.length > 0 && (
        <Block title={t("Available")}>
          {available.map((source) => (
            <Row key={`${source.extension}/${source.id}`}>
              <Text title={t(source.title)} detail={source.description && t(source.description)} />
              <Button disabled={subscribe.isPending} onClick={() => add(source)}>
                {t("Add")}
              </Button>
            </Row>
          ))}
        </Block>
      )}
      <Dialog open={adding !== null} onClose={() => setAdding(null)} title={t(adding?.title ?? "")}>
        {adding && (
          <FieldsForm
            fields={adding.params ?? {}}
            submit={t("Add")}
            busy={subscribe.isPending}
            onSubmit={(params) =>
              subscribe.mutate({ extension: adding.extension, source: adding.id, params })
            }
          />
        )}
      </Dialog>
    </>
  );
}

// Extensions

function Extensions() {
  const extensions = useCore("listExtensions").data ?? [];
  const [source, setSource] = useState("");
  const [plan, setPlan] = useState<InstallPlan | null>(null);
  const inspect = useTask(() => call("inspectExtension", { source: source.trim() }), setPlan);
  const update = useTask(
    (id: string) => call("findExtensionUpdate", { id }),
    (found) => (found ? setPlan(found) : toast(t("Already up to date"))),
  );
  const install = useTask(
    (token: string) => call("installExtension", { token }),
    (installed) => {
      setPlan(null);
      setSource("");
      if (installed.error) toast(installed.error, "error");
    },
  );
  const enable = useTask((change: { id: string; enabled: boolean }) =>
    call("enableExtension", change),
  );
  const remove = useTask((id: string) => call("removeExtension", { id }));
  const cancel = () => {
    if (plan) void call("cancelExtension", { token: plan.token });
    setPlan(null);
  };
  return (
    <>
      <Block
        title={t("Install")}
        hint={t(
          "From npm, including the private registries in your .npmrc, from Git, or from a directory.",
        )}
      >
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            inspect.mutate();
          }}
        >
          <input
            required
            value={source}
            onChange={(e) => setSource(e.target.value)}
            aria-label={t("Install")}
            placeholder="@me/sowuu-crm   git:git@github.com:me/ext.git#v1   /path/to/extension"
            className={cx(inputStyle, "font-mono text-[12px]")}
          />
          <Button type="submit" className="h-auto" disabled={inspect.isPending}>
            {inspect.isPending ? t("Downloading…") : t("Continue")}
          </Button>
        </form>
      </Block>
      <Block title={t("Installed")}>
        {extensions.map((e) => (
          <Row key={e.id}>
            <Text
              title={
                <>
                  {t(e.title)} <span className="font-normal text-faint">{e.version}</span>
                </>
              }
              detail={
                <>
                  {t(e.description)}
                  {e.origin !== "builtin" && (
                    <span className="block truncate font-mono text-[11.5px]">{e.source}</span>
                  )}
                </>
              }
              error={e.error}
            />
            {e.origin === "installed" && (
              <Button disabled={update.isPending} onClick={() => update.mutate(e.id)}>
                {t("Update")}
              </Button>
            )}
            {e.origin === "local" && (
              <Button onClick={() => void call("reloadExtension", { id: e.id })}>
                {t("Reload")}
              </Button>
            )}
            {e.origin !== "builtin" && (
              <Button onClick={() => remove.mutate(e.id)}>{t("Remove")}</Button>
            )}
            {e.origin !== "local" && (
              <Switch
                checked={e.enabled}
                label={t("Active")}
                onChange={(enabled) => enable.mutate({ id: e.id, enabled })}
              />
            )}
          </Row>
        ))}
      </Block>
      <Dialog
        open={plan !== null}
        onClose={cancel}
        title={plan?.installed ? t("Update extension") : t("Install extension")}
      >
        {plan && (
          <div className="space-y-4">
            <div>
              <p className="font-semibold">
                {plan.title}{" "}
                <span className="font-normal text-muted">
                  {plan.installed ? `${plan.installed} → ` : ""}
                  {plan.version}
                </span>
              </p>
              <p className="text-muted">{plan.description}</p>
              <p className="mt-1 truncate font-mono text-[11.5px] text-muted">
                {plan.source} {plan.commit?.slice(0, 10)}
              </p>
            </div>
            <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
              <dt className="text-muted">{t("Writes to")}</dt>
              <dd>{plan.owns.join(", ") || "–"}</dd>
              {Object.entries(plan.permissions).map(([kind, names]) => (
                <div key={kind} className="contents">
                  <dt className="text-muted">{t(kind)}</dt>
                  <dd>
                    {names.map((name) => (
                      <span
                        key={name}
                        className={cx(
                          "mr-2",
                          plan.installed &&
                            plan.added.includes(`${kind}: ${name}`) &&
                            "font-medium text-warn",
                        )}
                      >
                        {name}
                      </span>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
            <p className="rounded-lg bg-warn-soft px-3.5 py-2.5">
              {t(
                "It runs with all of your user's rights, here and on your other devices. Install it only if you trust its author.",
              )}
            </p>
            <div className="flex justify-end gap-2">
              <Button onClick={cancel}>{t("Cancel")}</Button>
              <Button
                kind="primary"
                disabled={install.isPending}
                onClick={() => install.mutate(plan.token)}
              >
                {plan.installed ? t("Update") : t("Install")}
              </Button>
            </div>
          </div>
        )}
      </Dialog>
    </>
  );
}

// Sync

function CopyBox({ text }: { text: string }) {
  return (
    <div className="flex items-start gap-1 rounded-lg bg-side py-2 pr-1.5 pl-3">
      <code className="max-h-32 min-w-0 flex-1 overflow-y-auto py-1 font-mono text-[12px] break-all whitespace-pre-wrap select-text">
        {text}
      </code>
      <IconButton
        label={t("Copy")}
        onClick={() => {
          void window.sowuu.copy(text);
          toast(t("Copied"));
        }}
      >
        <Copy size={13} />
      </IconButton>
    </div>
  );
}

function Sync({ open }: { open: (uri: string) => void }) {
  const status = useCore("status").data;
  const [recovery, setRecovery] = useState<string | null>(null);
  if (!status) return null;
  const [space] = status.spaces;
  return (
    <>
      {status.paused && <PausedBlock paused={status.paused} />}
      {(status.conflicts.length > 0 || status.problems.length > 0) && (
        <Block title={t("Needs attention")}>
          {status.conflicts.map((r) => (
            <Row key={r.uri}>
              <Text title={r.title} detail={t("Two versions")} />
              <Button onClick={() => open(r.uri)}>{t("Compare")}</Button>
            </Row>
          ))}
          {status.problems.map((p) => (
            <Row key={p.path}>
              <Text title={p.path} detail={t(p.message)} />
            </Row>
          ))}
        </Block>
      )}
      {space ? (
        <Connected space={space} here={status.device.id} onRecovery={setRecovery} />
      ) : (
        <Connect onRecovery={setRecovery} />
      )}
      {status.notices.length > 0 && (
        <Block title={t("Recent events")}>
          {status.notices.slice(0, 20).map((n) => (
            <Row key={n.id}>
              <Text
                title={t(n.message)}
                detail={[ago(n.time), n.path].filter(Boolean).join(" · ")}
              />
              <Button onClick={() => void call("dismissNotice", { id: n.id })}>
                {t("Dismiss")}
              </Button>
            </Row>
          ))}
        </Block>
      )}
      <Dialog
        open={recovery !== null}
        onClose={() => setRecovery(null)}
        title={t("Your recovery code")}
      >
        <div className="space-y-4">
          <CopyBox text={recovery ?? ""} />
          <p>
            {t(
              "Keep it somewhere safe outside this device. It is shown only once. If you lose all devices, nothing else can decrypt your context.",
            )}
          </p>
          <div className="flex justify-end">
            <Button kind="primary" onClick={() => setRecovery(null)}>
              {t("I have saved it")}
            </Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}

function PausedBlock({ paused }: { paused: { reason: string; count: number; sample: string[] } }) {
  const missing = paused.reason === "root-missing";
  return (
    <Block
      title={missing ? t("The context directory is missing") : t("Many resources disappeared")}
      hint={
        missing
          ? t("Nothing is treated as deleted. Reconnect the disk, or restore the files here.")
          : t("{n} at once, for example {sample}. Was that on purpose?", {
              n: paused.count,
              sample: paused.sample[0] ?? "",
            })
      }
    >
      <div className="flex gap-2">
        <Button kind="primary" onClick={() => void call("restoreMissing")}>
          {t("Put them back")}
        </Button>
        {!missing && (
          <Button kind="danger" onClick={() => void call("scan", { confirmDeletions: true })}>
            {t("Delete them everywhere")}
          </Button>
        )}
      </div>
    </Block>
  );
}

function Connected(props: {
  space: Awaited<ReturnType<Client["status"]>>["spaces"][number];
  here: string;
  onRecovery: (code: string) => void;
}) {
  const { space } = props;
  // The server does not announce it when a device joins.
  const devices = useCore("devices", {}, { refetchInterval: 3000 }).data ?? [];
  const [invite, setInvite] = useState<string | null>(null);
  const add = useTask(() => call("invite", {}), setInvite);
  const renew = useTask(() => call("renewRecoveryCode", {}), props.onRecovery);
  const revoke = useTask((device: string) => call("revoke", { device }));
  const sync = useTask(() => call("sync"));
  const disconnect = useTask(() => call("disconnect", {}));
  const detail = space.lastSync ? t("Synced {time}", { time: ago(space.lastSync) }) : t("Syncing…");
  return (
    <>
      <Block
        title={t("Server")}
        hint={t("It stores only encrypted content and cannot read names or text.")}
      >
        <Row>
          <Text
            title={space.server}
            detail={
              space.state === "offline" ? t("Offline, {n} waiting", { n: space.unsent }) : detail
            }
            error={space.error}
          />
          <Button disabled={sync.isPending} onClick={() => sync.mutate()}>
            {t("Sync now")}
          </Button>
          <ConfirmButton
            label={t("Disconnect")}
            question={t("Stop syncing on this device?")}
            consequence={t(
              "Files stay here. To connect again you need an invitation or the recovery code.",
            )}
            onConfirm={() => disconnect.mutate()}
          />
        </Row>
      </Block>
      <Block
        title={t("Devices")}
        action={
          <Button kind="primary" disabled={add.isPending} onClick={() => add.mutate()}>
            {t("Add a device")}
          </Button>
        }
      >
        {devices
          .filter((d) => !d.revoked)
          .map((d) => (
            <Row key={d.id}>
              <Text
                title={d.name}
                detail={
                  d.id === props.here
                    ? t("This device")
                    : t("Seen {time}", { time: ago(d.lastSeen) })
                }
              />
              {d.id !== props.here && (
                <ConfirmButton
                  kind="danger"
                  label={t("Remove")}
                  question={t("Remove {device}?", { device: d.name })}
                  consequence={t(
                    "It stops receiving changes. What it already has stays on its disk.",
                  )}
                  onConfirm={() => revoke.mutate(d.id)}
                />
              )}
            </Row>
          ))}
      </Block>
      <Block
        title={t("Recovery code")}
        hint={t(
          "Opens your context when no device is left. Creating a new one disables the old one.",
        )}
        action={
          <ConfirmButton
            label={t("Create a new code")}
            question={t("Replace the recovery code?")}
            consequence={t("The code you saved before stops working.")}
            onConfirm={() => renew.mutate()}
          />
        }
      />
      <Dialog open={invite !== null} onClose={() => setInvite(null)} title={t("Add a device")}>
        <div className="space-y-4">
          <p>
            {t("Within ten minutes, paste this into Sowuu on the other device. It works once.")}
          </p>
          <CopyBox text={invite ?? ""} />
          <p>{t("On a server without a screen, run:")}</p>
          <CopyBox
            text={`npm install -g sowuu\nsowuu join ${invite ?? ""}\nsowuu service install`}
          />
        </div>
      </Dialog>
    </>
  );
}

function Connect({ onRecovery }: { onRecovery: (code: string) => void }) {
  const [mode, setMode] = useState<"new" | "join" | "recover">("new");
  const [server, setServer] = useState("");
  const [secret, setSecret] = useState("");
  const connect = useTask(async () => {
    if (mode === "join") await call("join", { invite: secret });
    else if (mode === "recover") await call("join", { server, recoveryCode: secret });
    else onRecovery((await call("connect", { server, token: secret.trim() })).recoveryCode);
  });
  const labels = {
    new: ["First device", "Access token"],
    join: ["Invitation", "Invitation"],
    recover: ["Recovery code", "Recovery code"],
  } as const;
  return (
    <Block
      title={t("Connect your devices")}
      hint={t(
        "Sync runs through a server of your own, started with `sowuu server`. It stores only encrypted content.",
      )}
    >
      <div className="mb-4 flex gap-1" role="tablist">
        {(["new", "join", "recover"] as const).map((value) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={mode === value}
            onClick={() => setMode(value)}
            className={cx(
              "h-7 rounded-md px-2.5",
              mode === value ? "bg-select font-medium" : "text-muted hover:bg-hover",
            )}
          >
            {t(labels[value][0])}
          </button>
        ))}
      </div>
      <form
        className="max-w-md space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          connect.mutate();
        }}
      >
        {mode !== "join" && (
          <Labeled label={t("Server address")}>
            <input
              required
              type="url"
              value={server}
              onChange={(e) => setServer(e.target.value)}
              placeholder="https://sync.example.com"
              className={inputStyle}
            />
          </Labeled>
        )}
        <Labeled
          label={t(labels[mode][1])}
          hint={mode === "new" ? t("Printed by the server when it starts") : undefined}
        >
          <input
            required
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            className={cx(inputStyle, "font-mono text-[12px]")}
          />
        </Labeled>
        <Button kind="primary" type="submit" disabled={connect.isPending}>
          {connect.isPending ? t("Connecting…") : t("Connect")}
        </Button>
      </form>
    </Block>
  );
}

// This device

const MODES = [
  ["full", "Send and receive", "The usual choice"],
  ["receive", "Receive only", "Changes made here stay here"],
  ["mirror", "Mirror", "Changes made here are undone and kept aside"],
] as const;

function Device() {
  const status = useCore("status").data;
  const groups = useCore("groups").data ?? [];
  const configure = useTask((change: Parameters<Client["configure"]>[0]) =>
    call("configure", change),
  );
  if (!status) return null;
  const { policy } = status;
  const mode = policy.mirror ? "mirror" : status.receiveOnly ? "receive" : "full";
  const kinds = new Set(groups.map((g) => g.path.split("/")[1] as string));
  for (const excluded of policy.exclude ?? []) kinds.add(excluded);
  return (
    <>
      <Block title={status.device.name}>
        <Row>
          <Text
            title={t("Context directory")}
            detail={<code className="font-mono text-[12px] select-text">{status.root}</code>}
          />
          <Button onClick={() => void window.sowuu.openPath(status.root)}>{t("Show")}</Button>
        </Row>
        <Row>
          <Text
            title={t("Agents without file access")}
            detail={t("Add this command as an MCP server")}
          />
        </Row>
        <div className="mt-3">
          <CopyBox
            text={`${window.sowuu.cli.includes(" ") ? JSON.stringify(window.sowuu.cli) : window.sowuu.cli} mcp`}
          />
        </div>
      </Block>
      <Block title={t("Sync mode")}>
        {MODES.map(([id, label, hint]) => (
          <label key={id} className="flex items-start gap-3 py-1.5">
            <input
              type="radio"
              name="mode"
              checked={mode === id}
              className="mt-0.5 accent-accent"
              onChange={() =>
                configure.mutate({
                  policy: { ...policy, mirror: id === "mirror" },
                  receiveOnly: id !== "full",
                })
              }
            />
            <span>
              <span className="block font-medium">{t(label)}</span>
              <span className="block text-muted">{t(hint)}</span>
            </span>
          </label>
        ))}
      </Block>
      <Block
        title={t("Keep on this device")}
        hint={t(
          "What you turn off is removed only from this disk. It stays on your other devices.",
        )}
      >
        {[...kinds].sort().map((kind) => {
          const excluded = policy.exclude?.includes(kind) ?? false;
          return (
            <Row key={kind}>
              <Text title={kind} />
              <Switch
                checked={!excluded}
                label={kind}
                onChange={(on) => {
                  const rest = (policy.exclude ?? []).filter((x) => x !== kind);
                  configure.mutate({ policy: { ...policy, exclude: on ? rest : [...rest, kind] } });
                }}
              />
            </Row>
          );
        })}
      </Block>
      <Block title={t("Large attachments")} hint={t("Larger files are listed but not downloaded.")}>
        <select
          value={policy.maxFileSize ?? ""}
          aria-label={t("Large attachments")}
          onChange={(e) =>
            configure.mutate({
              policy: { ...policy, maxFileSize: Number(e.target.value) || undefined },
            })
          }
          className={cx(inputStyle, "max-w-48")}
        >
          <option value="">{t("Download everything")}</option>
          {[10, 50, 200, 1000].map((mb) => (
            <option key={mb} value={mb * 1_000_000}>
              {t("Up to {n} MB", { n: mb })}
            </option>
          ))}
        </select>
      </Block>
    </>
  );
}
