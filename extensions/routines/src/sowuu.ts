import { execFile } from "node:child_process";
import { Unavailable } from "@sowuu/sdk";
import type { Context, Values } from "@sowuu/sdk";

export function sowuu(args: string[], signal?: AbortSignal, input = ""): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      "sowuu",
      args,
      { signal, maxBuffer: 8 * 1024 * 1024 },
      (error, out, log) => {
        if (error) reject(new Error(log.trim() || error.message));
        else resolve(out.trim());
      },
    );
    child.stdin?.on("error", () => {}).end(input);
  });
}

type Subscription = {
  extension: string;
  source: string;
  params: Values;
  id: string;
  devices: string[];
  enabled: boolean;
};

/** A source can have several collectors, including the former one during a move. Only one may act. */
export async function subscription(params: Values, signal: AbortSignal) {
  const all = JSON.parse(await sowuu(["--json", "sub", "ls"], signal)) as Subscription[];
  const sub = all.find(
    (s) =>
      s.extension === "routines" &&
      s.source === "routine" &&
      s.enabled &&
      Object.keys(s.params).length === Object.keys(params).length &&
      Object.keys(params).every(
        (name) => JSON.stringify(s.params[name]) === JSON.stringify(params[name]),
      ),
  );
  if (!sub || sub.devices.length !== 1)
    throw new Unavailable("Choose one device for this routine in Sources");
  return { id: sub.id, device: sub.devices[0]! };
}

export type Change = {
  uri: string;
  revision: string;
  title?: string;
  change?: string;
  shortened?: boolean;
  files?: { path: string }[];
  origin?: { extension: string };
  moreFiles?: number;
};
type Batch = { changes: Change[]; mark: string };
type Page = Batch & { more: number };

export async function changes(ctx: Context, since?: string, prefix?: string): Promise<Batch> {
  const resources = ctx.resources as Context["resources"] & {
    changes?(options: { since?: string; prefix?: string }): Promise<Page>;
  };
  if (!resources.changes)
    throw new Unavailable("Update Sowuu to see what changed since the last run");
  const changes: Change[] = [];
  if (!since) {
    const { mark } = await resources.changes({ since: "now", prefix });
    return { changes, mark };
  }
  for (;;) {
    const page: Page = await resources.changes({ since, prefix });
    changes.push(...page.changes);
    if (!page.more) return { changes, mark: page.mark };
    since = page.mark;
  }
}
