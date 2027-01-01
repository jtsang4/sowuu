/** The agents whose conversations can be collected. This is also used on pages, so it has no code for Node.js. */
export const KNOWN = {
  "claude-code": { title: "Claude Code", resume: "claude --resume " },
  codex: { title: "Codex", resume: "codex resume " },
  antigravity: { title: "Antigravity", resume: "agy --conversation " },
  droid: { title: "Factory Droid", resume: "droid --resume " },
  // Its command line program does not know the conversations of its app.
  grok: { title: "Grok", resume: null },
  "kimi-code": { title: "Kimi Code", resume: "kimi --session session_" },
  pi: { title: "Pi", resume: "pi --session " },
} as const;

export type AgentId = keyof typeof KNOWN;

export const known = (agent: unknown) =>
  typeof agent === "string" && Object.hasOwn(KNOWN, agent) ? KNOWN[agent as AgentId] : null;

/** What continues a conversation in a terminal. The agents look for it from the directory where it began. */
export function commandFor(
  uri: string,
  { agent, directory, complete }: Record<string, unknown>,
): string | null {
  // The agent does not have it any more.
  const resume = complete === false ? null : known(agent)?.resume;
  const id = uri.split("/").at(-1);
  if (!resume || !id) return null;
  const quoted = typeof directory === "string" && `'${directory.replaceAll("'", `'\\''`)}'`;
  return `${quoted ? `cd ${quoted} && ` : ""}${resume}${id}`;
}
