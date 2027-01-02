import { resolve } from "node:path";
import type { KnowingAgents, KnowingDevice } from "@sowuu/core/core";
import { AGENT_VARIABLES } from "@sowuu/core/agent-files";
import { plural } from "./changes.ts";

/** Where the agents of this shell have their files, which the background process cannot know. */
export const movedAgents = (env = process.env): Record<string, string> =>
  Object.fromEntries(
    AGENT_VARIABLES.flatMap((name) => (env[name] ? [[name, resolve(env[name])]] : [])),
  );

export const NO_PAGE = `No page selected. Run sowuu agents add for Sowuu instructions only, or sowuu agents add <page> for a page you wrote.`;

/** For agents. Whoever gets the page reads the rest of it there. */
export const AGENTS_HELP = `
For agents: at setup, run \`sowuu agents add\` (or \`--no-page\` to drop an old page) for Sowuu instructions with no
agent-written rules. Add a page only when the user asks to tell all agents, or states a lasting preference: write down
a rule only when they stated it, with their words in quotes and the day, replacing what it contradicts.
It is for the agents on this device. Use \`add --all\` only if the user named their other devices too.`;

/** `place` prints the directory of an address, and `here` is this device. */
export function describeAgents(
  { page, everywhere, devices }: KnowingAgents,
  place: (uri: string) => string,
): string {
  if (!page) {
    if (!devices.some(({ on }) => on)) return NO_PAGE;
    const lines = [
      "Sowuu instructions only (no page selected). Add a page with sowuu agents add <page>.",
      ...devices.flatMap((device) => ["", ...describeDevice(device)]),
    ];
    if (devices.length > 1) {
      lines.push("", everywhere ? "Devices that join later are included." : ALL);
    }
    return lines.join("\n");
  }
  const { uri, title, characters, deleted, byAgent, change } = page;
  const note = deleted
    ? "(deleted)"
    : `(${plural(characters, "character")}${byAgent ? ", written down by agents" : ""})`;
  const lines = [
    `${place(uri)}  ${title}  ${note}`,
    ...devices.flatMap((device) => ["", ...describeDevice(device)]),
  ];
  if (devices.length > 1) {
    lines.push("", everywhere ? "Devices that join later are included." : ALL);
  }
  if (change) {
    lines.push(
      "",
      change.waiting ? "Waiting for your approval:" : "Changes for the next conversation:",
      ...change.removed.map((line) => `  - ${line}`),
      ...change.added.map((line) => `  + ${line}`),
    );
    lines.push(
      change.waiting
        ? "Approve with `sowuu agents approve`, undo with `sowuu agents undo`, or review in Overview."
        : "Undo with `sowuu agents undo`, or review in Overview.",
    );
  }
  return lines.join("\n");
}
const ALL = "Include all devices, including future ones: sowuu agents add --all";

export function describeDevice({ name, id, here, on, state, agents }: KnowingDevice): string[] {
  const title = `${name ?? id}${here ? " (this device)" : ""}`;
  if (state === "unknown" && on) return [`${title}: waiting for sync or a Sowuu update`];
  if (state === "older" && on && agents.length === 0) return [`${title}: waiting for sync`];
  if (!on && agents.length === 0) return [`${title}: page off`];
  if (agents.length === 0) return [`${title}: no supported agents found`];
  const width = (key: "title" | "file") => Math.max(...agents.map((agent) => agent[key].length));
  const [first, second] = [width("title"), width("file")];
  const old = on ? "waiting for sync" : "removal pending sync";
  return [
    title,
    ...agents.flatMap((agent) => {
      const says = {
        ready: state === "older" ? old : "ready for the next conversation",
        cut: "file too long to read in full",
        failed: `FAILED: ${agent.message ?? "the file cannot be written"}`,
      }[agent.state];
      const more = [
        agent.target && `is a link to ${agent.target}`,
        agent.repository && `a Git commit in ${agent.repository} could include your page`,
      ].filter(Boolean);
      return [
        `  ${agent.title.padEnd(first)}  ${agent.file.padEnd(second)}  ${says}`,
        ...more.map((text) => `  ${" ".repeat(first)}  ${text}`),
      ];
    }),
  ];
}

/** What of it somebody has to know who asks how Sowuu is. */
export function troublesOf({ page, devices }: KnowingAgents, place: (uri: string) => string) {
  const [here] = devices;
  return [
    page?.change?.waiting && "Waiting: changes to your page need approval. See `sowuu agents`",
    page &&
      devices.some(({ on }) => on) &&
      page.long &&
      `The page about you has ${page.characters} characters, and every conversation reads it. Shorten it: ${place(page.uri)}`,
    ...(here?.agents ?? [])
      .filter(({ state }) => state !== "ready")
      .map(({ title }) => `${title}: check the instruction file. See \`sowuu agents\``),
  ].filter((line) => typeof line === "string");
}
