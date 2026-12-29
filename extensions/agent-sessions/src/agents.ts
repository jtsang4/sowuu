import type { AgentRun } from "./session.ts";

/** The agents of a conversation, as its text lists them below what was said. */
const LIST = /(?:^|\n)## Agents\n\n((?:- \[[^\n]*\]\(agents\/[^\n]*\n?)+)$/;
const ENTRY = /^- \[(.*)\]\((agents\/[^)]+\.md)\)(?: · (.*))?$/;

export interface ListedAgent {
  file: string;
  title: string;
  /** What kind of agent it was, the run of a workflow that started it, and its model. */
  detail: string;
}

export const agentFile = ({ id }: Pick<AgentRun, "id">) => `agents/${id}.md`;

const titleOf = ({ title, session }: AgentRun) =>
  (title ?? session.title).replace(/[[\]]/g, "").replace(/\s+/g, " ").trim() || "Agent";

export const withAgents = {
  /** `earlier`: agents that were stored before, and whose files are gone at the source. */
  body(text: string, agents: AgentRun[], earlier: ListedAgent[] = []): string {
    if (agents.length + earlier.length === 0) return text;
    const ordered = agents.toSorted((a, b) =>
      (a.session.started ?? "").localeCompare(b.session.started ?? ""),
    );
    const listed = ordered.map((run) => ({
      file: agentFile(run),
      title: titleOf(run),
      detail: [run.role, run.workflow, run.session.model].filter(Boolean).join(" · "),
    }));
    const lines = [...earlier, ...listed].map(({ file, title, detail }) =>
      [`- [${title}](${file})`, detail].filter(Boolean).join(" · "),
    );
    return [text, `## Agents\n\n${lines.join("\n")}`].filter(Boolean).join("\n\n");
  },

  /** The file of one agent. */
  text(run: AgentRun): string {
    const { role, workflow, session } = run;
    const { started: date, updated, model } = session;
    const meta = Object.entries({ title: titleOf(run), role, workflow, date, updated, model })
      .filter(([, value]) => value !== null)
      .map(([name, value]) => `${name}: ${JSON.stringify(value)}`);
    return `---\n${meta.join("\n")}\n---\n${session.text}\n`;
  },

  /** What was said, from the file of an agent. */
  said: (file: string) => file.replace(/^---\n[\s\S]*?\n---\n/, "").trim(),

  /** Takes the list off the text again. */
  read(body: string): { text: string; agents: ListedAgent[] } {
    const found = LIST.exec(body.trimEnd());
    if (!found) return { text: body, agents: [] };
    const agents = found[1]!.split("\n").flatMap((line): ListedAgent[] => {
      const [, title, file, detail = ""] = ENTRY.exec(line) ?? [];
      return title && file ? [{ title, file, detail }] : [];
    });
    return { text: body.slice(0, found.index).trimEnd(), agents };
  },
};
