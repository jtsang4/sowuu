import { localTime } from "@sowuu/core/dates";
import type { Status } from "./launch.ts";

export const OFFLINE_STALE = 60_000;
export const IDLE_STALE = 6 * 60_000;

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
