import { execFile } from "node:child_process";
import { sowuuCommand, Unavailable } from "@sowuu/sdk";
import type { ChangesRequest, Context, ResourceChange, ResourceChanges, Values } from "@sowuu/sdk";
import { REASONS } from "./words.ts";

/** `notice` gets what the command says beside its result, for example about files that it renamed. */
export function sowuu(
  args: string[],
  signal?: AbortSignal,
  input = "",
  notice?: (text: string) => void,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      ...sowuuCommand(args),
      { signal, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
      (error, out, log) => {
        if (error) reject(new Error(log.trim() || error.message, { cause: error.code }));
        else {
          if (log.trim()) notice?.(log.trim());
          resolve(out.trim());
        }
      },
    );
    child.stdin?.on("error", () => {}).end(input);
  });
}

type Subscription = {
  extension: string;
  source: string;
  title?: string;
  values?: string[];
  params: Values;
  id: string;
  devices: string[];
  leaving: string[];
  enabled: boolean;
  notifies?: boolean;
  startsAgent?: boolean;
  interval?: number;
  state?: { lastSuccess?: number | null; error?: string | null };
  collectors: {
    name: string;
    here?: boolean;
    leaving?: boolean;
    away?: number | null;
    stopped?: {
      kind: string;
      message?: string;
      hint?: string;
      since?: number;
      lastSeen?: number;
    } | null;
  }[];
};

export interface SourceNotice {
  name: string;
  message: string;
  hint?: string;
  since?: number;
}

export const LIST = ["--json", "auto", "ls"];

/** The routine with exactly these parameters in the output of `LIST`. */
export function find(list: string, params: Values) {
  return (JSON.parse(list) as Subscription[]).find(
    (s) =>
      s.extension === "routines" &&
      s.source === "routine" &&
      Object.keys(s.params).length === Object.keys(params).length &&
      Object.keys(params).every(
        (name) => JSON.stringify(s.params[name]) === JSON.stringify(params[name]),
      ),
  );
}

/** Whether an agent on this device goes on from the answers to its questions. */
export const goesOn = (list: string) =>
  (JSON.parse(list) as Subscription[]).some(
    (s) =>
      s.extension === "questions" &&
      s.source === "go-on" &&
      s.enabled &&
      (s.collectors ?? []).some(({ here, leaving }) => here && !leaving),
  );

const STALE_MIN = 24 * 3600_000;

/** During a move the former device goes on until the new one has asked once. Only one may act. */
export async function subscription(params: Values, signal: AbortSignal) {
  const raw = await sowuu(LIST, signal);
  const sub = find(raw, params);
  if (!sub?.enabled || sub.devices.length !== 1) throw new Unavailable(REASONS.device);
  const now = Date.now();
  const repairs: SourceNotice[] = (JSON.parse(raw) as Subscription[])
    .filter((s) => s.enabled && !s.notifies && !s.startsAgent && s.extension !== "routines")
    .flatMap((s) => {
      const name = [s.title, ...(s.values ?? [])].filter(Boolean).join(" · ") || s.id;
      const stale = Math.max(STALE_MIN, 2 * (s.interval ?? 3600) * 1000);
      const notice = (message: string, since?: number | null, hint?: string): SourceNotice[] => [
        { name, message, ...(hint && { hint }), ...(since && { since }) },
      ];
      const last = s.state?.lastSuccess;
      return (s.collectors ?? []).flatMap((c) => {
        if (c.leaving) return [];
        const { stopped } = c;
        if (stopped && stopped.kind !== "paused") {
          const message =
            stopped.message ??
            (stopped.kind === "unseen"
              ? "Collecting device has not synced"
              : stopped.kind === "agent"
                ? "Needs an agent to repair it"
                : "Not up to date");
          return notice(
            message,
            stopped.since ?? stopped.lastSeen ?? (c.here ? last : null),
            stopped.hint,
          );
        }
        if (c.away) return notice("Collecting device has been offline", c.away);
        if (c.here && last && now - last > stale) return notice("Has not updated recently", last);
        return [];
      });
    });
  return {
    id: sub.id,
    device: sub.leaving[0] ?? sub.devices[0]!,
    moves: sub.leaving.length > 0,
    ...(repairs.length > 0 && { repairs }),
  };
}

/** Whether a resource is the person's own, and not something a source brought in. */
export async function isAuthored(uri: string, signal?: AbortSignal) {
  const { kind } = JSON.parse(await sowuu(["--json", "read", uri], signal)) as { kind?: string };
  return kind === "authored";
}

type Page = Pick<ResourceChanges, "changes" | "mark" | "since"> & {
  more?: number;
  rest?: { request: ChangesRequest }[];
};

/** A summary's mark already covers all its folders. Their own marks only continue that folder. */
export async function changes(ctx: Context, since = "now", prefix?: string) {
  const requests: ChangesRequest[] = [{ since, prefix }];
  const found = new Map<string, ResourceChange>();
  let mark = since;
  let start = since;
  for (const request of requests) {
    const page: Page = await ctx.resources.changes(request);
    if (request === requests[0]) start = page.since;
    if (request.prefix === prefix) mark = page.mark;
    for (const row of page.changes) {
      if (prefix || !row.origin) found.set(row.uri, row);
    }
    if (page.rest) {
      for (const group of page.rest) requests.push(group.request);
    } else if (page.more) {
      requests.push({ prefix: request.prefix, since: page.mark });
    }
  }
  return { changes: [...found.values()], mark, since: start };
}
