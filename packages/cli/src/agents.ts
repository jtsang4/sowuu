import { resolve } from "node:path";
import type { KnowingAgents, KnowingDevice } from "@sowuu/core/core";
import { AGENT_VARIABLES } from "@sowuu/core/agent-files";
import { plural } from "./changes.ts";

/** Where the agents of this shell have their files, which the background process cannot know. */
export const movedAgents = (env = process.env): Record<string, string> =>
  Object.fromEntries(
    AGENT_VARIABLES.flatMap((name) => (env[name] ? [[name, resolve(env[name])]] : [])),
  );

export const NO_PAGE = `No page selected. Run sowuu agents add <page> with the path of a page you wrote.
To start one, write personal/note/me/index.md in your context directory. You might include who you are,
how you like to work and where you keep things.`;

/** For agents. Whoever gets the page reads the rest of it there. */
export const AGENTS_HELP = `
For agents: add a page only if the user asked to tell all agents or to set up agents to carry their affairs on, and
show them what you put on it. Write it in their words. If they only repeat a wish, offer a draft and wait for their
answer. Lasting preferences belong on the page, in the place of what they contradict. A subject, or what matters once
a year, gets a page of its own.
It is for the agents on this device. Use \`add --all\` only if the user named their other devices too.
Use \`sowuu agents tools\` to list names of programs, skills and connectors here without reading secrets.`;

/** `place` prints the directory of an address, and `here` is this device. */
export function describeAgents(
  { page, everywhere, devices }: KnowingAgents,
  place: (uri: string) => string,
): string {
  if (!page) return NO_PAGE;
  const { uri, title, characters, deleted, change } = page;
  const lines = [
    `${place(uri)}  ${title}  ${deleted ? "(deleted)" : `(${plural(characters, "character")})`}`,
    ...devices.flatMap((device) => ["", ...describeDevice(device)]),
  ];
  if (devices.length > 1) {
    lines.push("", everywhere ? "Devices that join later are included." : ALL);
  }
  if (change) {
    lines.push(
      "",
      change.waiting ? "Waiting for your approval:" : "Changes for the next session:",
      ...change.removed.map((line) => `  - ${line}`),
      ...change.added.map((line) => `  + ${line}`),
    );
    lines.push("Review or undo these changes in Overview.");
    if (change.waiting && devices[0]?.on)
      lines.push(`Once the user has approved them: sowuu agents add ${place(uri)}`);
  }
  return lines.join("\n");
}
const ALL = "Include all devices, including future ones: sowuu agents add --all";

export function describeDevice({ name, id, here, on, state, agents }: KnowingDevice): string[] {
  const title = `${name ?? id}${here ? " (this device)" : ""}`;
  if (state === "unknown" && on) return [`${title}: waiting for sync or a Sowuu update`];
  if (!on && agents.length === 0) return [`${title}: page off`];
  if (agents.length === 0) return [`${title}: no supported agents found`];
  const width = (key: "title" | "file") => Math.max(...agents.map((agent) => agent[key].length));
  const [first, second] = [width("title"), width("file")];
  const old = on ? "waiting for sync" : "removal pending sync";
  return [
    title,
    ...agents.flatMap((agent) => {
      const says = {
        ready: state === "older" ? old : "ready for the next session",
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
  if (!page) return [];
  return [
    page.change?.waiting && "Waiting: changes to your page need approval. See `sowuu agents`",
    devices.some(({ on }) => on) &&
      page.long &&
      `The page about you has ${page.characters} characters, and every session reads it. Shorten it: ${place(page.uri)}`,
    ...(here?.agents ?? [])
      .filter(({ state }) => state !== "ready")
      .map(({ title }) => `${title}: check the instruction file. See \`sowuu agents\``),
  ].filter((line) => typeof line === "string");
}
