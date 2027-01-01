/** Thin wrapper for invoking the running `sowuu` CLI without a shell. */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { sowuuCommand } from "@sowuu/sdk";

const run = promisify(execFile);

export interface SubInfo {
  id: string;
  extension: string;
  source: string;
  params: Record<string, unknown>;
  here: boolean;
  enabled: boolean;
  devices: string[] | "all";
  collectors?: {
    id: string;
    name: string;
    here: boolean;
    stopped?: { kind: string; since?: number } | null;
  }[];
}

export async function runSowuu(
  args: readonly string[],
  options: { signal?: AbortSignal; env?: Record<string, string> } = {},
): Promise<string> {
  const [cmd, argv] = sowuuCommand(args);
  const { stdout } = await run(cmd, argv, {
    encoding: "utf8",
    signal: options.signal,
    env: options.env ? { ...process.env, ...options.env } : process.env,
    windowsHide: true,
  });
  return stdout.trim();
}

export async function statusRoot(signal?: AbortSignal): Promise<{ root: string; device: string }> {
  const out = await runSowuu(["--json", "status"], { signal });
  const parsed = JSON.parse(out) as { root: string; device: { name: string } };
  return { root: parsed.root, device: parsed.device.name };
}

export async function listKeptSubscriptions(signal?: AbortSignal): Promise<SubInfo[]> {
  const out = await runSowuu(["--json", "sub", "ls"], { signal });
  const all = JSON.parse(out) as SubInfo[];
  return all.filter((s) => s.extension === "kept" && s.source === "service");
}

export async function findServiceSubscription(
  service: string,
  signal?: AbortSignal,
): Promise<SubInfo | null> {
  const all = await listKeptSubscriptions(signal);
  return all.find((s) => s.params.service === service) ?? null;
}

export async function ensureServiceSubscription(
  service: string,
  signal?: AbortSignal,
): Promise<{ sub: SubInfo; created: boolean }> {
  const existing = await findServiceSubscription(service, signal);
  if (existing) return { sub: existing, created: false };
  const out = await runSowuu(["--json", "sub", "add", "kept/service", `service=${service}`], {
    signal,
  });
  const created = JSON.parse(out) as SubInfo;
  return { sub: created, created: true };
}

export async function runSubscriptionNow(subId: string, signal?: AbortSignal): Promise<void> {
  await runSowuu(["sub", "run", subId], { signal });
}
