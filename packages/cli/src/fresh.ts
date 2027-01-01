import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { OverviewItem } from "@sowuu/core/core";
import { localTime, needsPerson } from "@sowuu/core/dates";
import type { Status } from "./launch.ts";

export const OFFLINE_STALE = 60_000;
export const IDLE_STALE = 6 * 60_000;

export const endOfTomorrow = (at: number) => {
  const d = new Date(at);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 23, 59, 59, 999).getTime();
};

type Space = Status["spaces"][number];

/** Spaces in scope whose content here may be missing changes from other devices. */
export function staleSpaces(
  status: Pick<Status, "spaces" | "devices">,
  scope: string | null,
  now = Date.now(),
): Space[] {
  const first = scope ? scope.split("/")[0] : null;
  const spaceName = first && status.spaces.some((space) => space.name === first) ? first : null;
  const fallbackOthers = status.devices.length > 1;
  return status.spaces.filter((space) => {
    if (spaceName && space.name !== spaceName) return false;
    if (space.state === "syncing") return false;
    if (!(space.hasOthers ?? fallbackOthers)) return false;
    if (space.lastSync === null) return space.state === "offline";
    const age = now - space.lastSync;
    return age > (space.state === "offline" ? OFFLINE_STALE : IDLE_STALE);
  });
}

/** One line saying what it means first, then since when, or null when in step. */
export function staleNotice(
  status: Pick<Status, "spaces" | "devices">,
  scope: string | null,
  ago: (time: number, now?: number) => string,
  dateAndTime: (time: number) => string,
  now = Date.now(),
): string | null {
  const stale = staleSpaces(status, scope, now);
  if (stale.length === 0) return null;
  const changes = stale.map(({ name, lastSync }) => {
    const where = status.spaces.length > 1 ? ` in ${name}` : "";
    return lastSync === null
      ? `${where} that never arrived here`
      : `${where} since ${dateAndTime(lastSync)} (${ago(lastSync, now)})`;
  });
  // A server that refuses or is full also counts, so this does not say that the network is missing.
  const reason = stale.some(({ state }) => state === "offline") ? ". Sync does not work now" : "";
  return `This content may be out of date: other devices may have changes${changes.join(",")}${reason}. Tell the user before acting on it.`;
}

/** One line total in a sandbox, never two that say nearly the same. */
export function sandboxNotice(endedAt: number | null, stale: string | null): string {
  const tail = "Check the file itself when that matters.";
  if (!stale) {
    return endedAt === null
      ? `Local snapshot. Recent changes may be missing. ${tail}`
      : `Sowuu is not running. Local snapshot from ${localTime(endedAt)}. ${tail} Ask to run \`sowuu daemon start\` outside the sandbox.`;
  }
  const lower = stale[0]!.toLowerCase() + stale.slice(1);
  return endedAt === null
    ? `Local snapshot; ${lower} ${tail}`
    : `Sowuu is not running. Local snapshot from ${localTime(endedAt)}; ${lower} ${tail} Ask to run \`sowuu daemon start\` outside the sandbox.`;
}

/** Items of any type that wait for the person now and end by the end of tomorrow (local time). */
export const urgentWaiting = (items: readonly OverviewItem[], now = Date.now()) => {
  const cutoff = endOfTomorrow(now);
  return items.filter(
    (item) =>
      needsPerson(item) &&
      item.date &&
      !item.date.isOverdue &&
      item.date.end > now &&
      item.date.end <= cutoff,
  );
};

const two = (n: number) => String(n).padStart(2, "0");
const whenText = (end: number, now: number) => {
  const a = new Date(now);
  const b = new Date(end);
  const day =
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
      ? "today"
      : "tomorrow";
  return `${day} ${two(b.getHours())}:${two(b.getMinutes())}`;
};

/** One factual line naming urgent items waiting for the person, or null if none end by the end of tomorrow. */
export function urgentNotice(
  items: readonly OverviewItem[],
  shown: (path: string) => string,
  now = Date.now(),
): string | null {
  const urgent = urgentWaiting(items, now);
  if (!urgent.length) return null;
  if (urgent.length === 1) {
    const [item] = urgent;
    return `Waiting for the user until ${whenText(item!.date!.end, now)}: "${item!.title}" (${shown(item!.dir)})`;
  }
  const list = urgent
    .slice(0, 3)
    .map((item) => `"${item.title}" until ${whenText(item.date!.end, now)} (${shown(item.dir)})`)
    .join("; ");
  const more = urgent.length > 3 ? `; and ${urgent.length - 3} more` : "";
  return `Waiting for the user: ${list}${more}`;
}

const CHAT_ENVS = [
  "CLAUDE_CODE_SESSION_ID",
  "CODEX_THREAD_ID",
  "CODEX_SESSION_ID",
  "TERM_SESSION_ID",
  "TMUX_PANE",
  "WT_SESSION",
];

/**
 * Remembers per chat/shell session which urgent revisions were already shown.
 * When `home` is read-only and cannot remember, only starter commands (`changes`, `skills`) show the line.
 */
export function isNewUrgent(
  home: string,
  revisions: readonly string[],
  starter = false,
  env: NodeJS.ProcessEnv = process.env,
  ppid = process.ppid,
): boolean {
  const chat = CHAT_ENVS.map((k) => env[k]).find(Boolean) ?? String(ppid);
  const revs = [...revisions].sort().join(",");
  const file = join(home, "urgent-shown.json");
  try {
    const prev = JSON.parse(readFileSync(file, "utf8")) as { chat?: string; revs?: string };
    if (prev.chat === chat && prev.revs === revs) return false;
  } catch {}
  try {
    writeFileSync(file, JSON.stringify({ chat, revs }));
    return true;
  } catch {
    return starter;
  }
}
