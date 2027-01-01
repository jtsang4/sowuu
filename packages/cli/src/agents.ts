import { resolve } from "node:path";
import type { KnowingAgents, KnowingDevice } from "@sowuu/core/core";
import { AGENT_VARIABLES } from "@sowuu/core/agent-files";

/** Where the agents of this shell have their files, which the background process cannot know. */
export const movedAgents = (env = process.env): Record<string, string> =>
  Object.fromEntries(
    AGENT_VARIABLES.flatMap((name) => (env[name] ? [[name, resolve(env[name])]] : [])),
  );

export const NO_PAGE = `Say which page is about you: sowuu agents add <path>
Any page will do. Without one, write it first, such as personal/note/me/index.md in the context directory. It is a good
start to say who you are, how you want things, and how you keep your things.`;

/** `place` prints the directory of an address, and `here` is this device. */
export function describeAgents(
  { note, everywhere, devices }: KnowingAgents,
  place: (uri: string) => string,
): string {
  if (!note) return `Your agents know nothing about you. ${NO_PAGE}`;
  const { uri, title, characters, deleted, change } = note;
  const lines = [
    `${place(uri)}  ${title}  ${deleted ? "(deleted)" : `(${characters} characters)`}`,
    ...devices.flatMap((device) => ["", ...describeDevice(device)]),
  ];
  if (devices.length > 1) {
    lines.push("", everywhere ? "Devices that join later are included." : ALL);
  }
  if (change) {
    lines.push(
      "",
      change.waiting
        ? "Changed while nobody was there, so agents do not have this yet:"
        : "Changed since you last looked. Agents have it already:",
      ...change.removed.map((line) => `  - ${line}`),
      ...change.added.map((line) => `  + ${line}`),
    );
    const yes = change.waiting ? "Let them have it" : "Do not show it again";
    lines.push(`${yes}: sowuu agents add ${place(uri)}`);
    lines.push(`Undo it: sowuu history ${place(uri)}`);
  }
  return lines.join("\n");
}
const ALL = "On all of them, and on those that join later: sowuu agents add --all";

export function describeDevice({ name, id, here, on, state, agents }: KnowingDevice): string[] {
  const title = `${name ?? id}${here ? " (this device)" : ""}`;
  if (state === "unknown" && on)
    return [`${title}: agreed, but its Sowuu is too old or was not there yet`];
  if (!on && agents.length === 0) return [`${title}: its agents know nothing`];
  if (agents.length === 0) return [`${title}: there is no agent that Sowuu knows`];
  const width = (key: "title" | "file") => Math.max(...agents.map((agent) => agent[key].length));
  const [first, second] = [width("title"), width("file")];
  const old = on ? "has an earlier version" : "has it until this device is there again";
  return [
    title,
    ...agents.flatMap((agent) => {
      const says = {
        ready: state === "older" ? old : "knows it from its next session on",
        cut: "stops reading before the end, because the file is too long",
        failed: `FAILED: ${agent.message ?? "the file cannot be written"}`,
      }[agent.state];
      const more = [
        agent.target && `is a link to ${agent.target}`,
        agent.repository && `is in the Git repository ${agent.repository}, so do not publish it`,
      ].filter(Boolean);
      return [
        `  ${agent.title.padEnd(first)}  ${agent.file.padEnd(second)}  ${says}`,
        ...more.map((text) => `  ${" ".repeat(first)}  ${text}`),
      ];
    }),
  ];
}

/** What of it somebody has to know who asks how Sowuu is. */
export function troublesOf({ note, devices }: KnowingAgents, place: (uri: string) => string) {
  const [here] = devices;
  if (!note) return [];
  return [
    note.change?.waiting && "The page about you changed while nobody was there. See `sowuu agents`",
    devices.some(({ on }) => on) &&
      note.long &&
      `The page about you has ${note.characters} characters, and every session reads it. Shorten it: ${place(note.uri)}`,
    ...(here?.agents ?? [])
      .filter(({ state }) => state !== "ready")
      .map(({ title }) => `${title} does not know all about you. See \`sowuu agents\``),
  ].filter((line) => typeof line === "string");
}
