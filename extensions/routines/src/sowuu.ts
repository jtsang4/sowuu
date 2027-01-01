import { execFile } from "node:child_process";
import { Unavailable } from "@sowuu/sdk";
import type { ChangesRequest, Context, ResourceChange, ResourceChanges, Values } from "@sowuu/sdk";

/** `notice` gets what the command says beside its result, for example about files that it renamed. */
export function sowuu(
  args: string[],
  signal?: AbortSignal,
  input = "",
  notice?: (text: string) => void,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      "sowuu",
      args,
      { signal, maxBuffer: 8 * 1024 * 1024 },
      (error, out, log) => {
        if (error?.code === "ENOENT")
          reject(
            new Unavailable(
              "The background process did not find the command sowuu in its PATH. Routines need it, and do not work on Windows yet",
            ),
          );
        else if (error) reject(new Error(log.trim() || error.message));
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
  params: Values;
  id: string;
  devices: string[];
  collectors: { name: string }[];
  enabled: boolean;
};

export const LIST = ["--json", "sub", "ls"];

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

/** A source can have several collectors, including the former one during a move. Only one may act. */
export async function subscription(params: Values, signal: AbortSignal) {
  const sub = find(await sowuu(LIST, signal), params);
  if (!sub?.enabled || sub.devices.length !== 1)
    throw new Unavailable("Choose one device for this routine in Sources");
  return { id: sub.id, device: sub.devices[0]! };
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
