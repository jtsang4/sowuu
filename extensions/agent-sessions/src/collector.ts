import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { defineCollector } from "@sowuu/sdk";
import type { CollectorContext, SourceDefinition } from "@sowuu/sdk";
import { agentFile, withAgents } from "./agents.ts";
import { groupClaude, nameClaude, readClaude } from "./claude.ts";
import { Codex, nameCodex } from "./codex.ts";
import { original, piecesIn } from "./files.ts";
import type { Piece } from "./files.ts";
import { resume } from "./session.ts";
import type { Whole } from "./session.ts";

/** A conversation that is still going is saved at most this often. */
const ACTIVE = 10 * 60_000;
const QUIET = 2 * 60_000;

interface Agent {
  id: string;
  title: string;
  directories: string[];
  /** The files of each conversation, beginning with its own newest transcript. */
  group(pieces: Piece[]): Promise<Map<string, Piece[]>>;
  /** Conversations of agents that `group` put with the one that started them. */
  absorbed(): { id: string; into: string }[];
  read(id: string, pieces: Piece[]): Promise<Whole>;
  /** Where the original of a file goes. */
  name(piece: Piece, id: string, isFirst: boolean): string;
}

const codex = new Codex();
const AGENTS: Agent[] = [
  {
    id: "claude-code",
    title: "Claude Code",
    directories: [join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "projects")],
    group: async (pieces) => groupClaude(pieces),
    absorbed: () => [],
    read: (_, pieces) => readClaude(pieces),
    name: nameClaude,
  },
  {
    id: "codex",
    title: "Codex",
    directories: ["sessions", "archived_sessions"].map((name) =>
      join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), name),
    ),
    group: (pieces) => codex.group(pieces),
    absorbed: () => codex.absorbed,
    read: (id) => codex.read(id),
    name: nameCodex,
  },
];

const params: SourceDefinition["params"] = {
  directory: {
    type: "string",
    label: "Directory",
    description: "Only when the sessions are not in the usual place",
    perDevice: true,
  },
  keepOriginal: {
    type: "boolean",
    label: "Keep the complete original",
    description: "Compressed, including tool output. Without it only the readable text is kept.",
    default: true,
  },
};

/** Changes with any of the files. A conversation of one file has the version that it always had. */
function versionOf(pieces: Piece[]): string {
  const last = Math.max(...pieces.map(({ time }) => time));
  if (Date.now() - last < QUIET) return `active-${Math.floor(last / ACTIVE)}`;
  const versions = pieces.map(({ size, time }) => `${size}-${Math.round(time)}`);
  if (versions.length === 1) return versions[0]!;
  const all = pieces.map(({ name }, i) => `${name} ${versions[i]}`).sort();
  return createHash("sha256").update(all.join("\n")).digest("hex").slice(0, 20);
}

function sourceFor(agent: Agent, ctx: CollectorContext): SourceDefinition {
  let found = new Map<string, Piece[]>();
  return {
    id: agent.id,
    title: agent.title,
    description: `Your ${agent.title} conversations, searchable from every device and agent`,
    params,
    interval: 120,
    relation: "own",
    writes: `agent-session/${agent.id}`,
    perDevice: true,

    async changes({ params: { directory } }) {
      const directories = typeof directory === "string" ? [directory] : agent.directories;
      found = await agent.group(await piecesIn(directories));
      // Agents delete old transcripts by themselves. Keeping them is the point, so that is not reported.
      return {
        items: [...found].map(([id, pieces]) => ({
          id: `${ctx.device.slug}/${id}`,
          version: versionOf(pieces),
        })),
        absorbed: agent.absorbed().map(({ id, into }) => ({
          id: `${ctx.device.slug}/${id}`,
          into: `${ctx.device.slug}/${into}`,
        })),
      };
    },

    async fetch({ id: item, params: { keepOriginal }, stored }) {
      const id = item.slice(item.indexOf("/") + 1);
      const pieces = found.get(id);
      if (!pieces) return null;
      const { session, agents: all } = await agent.read(id, pieces);
      const agents = all.filter((run) => run.session.text);
      if (session.turns === 0 && agents.length === 0) return null;
      const files: Record<string, string | Uint8Array> = {};
      for (const run of agents) files[agentFile(run)] = withAgents.text(run);
      if (keepOriginal) {
        for (const [i, piece] of pieces.entries()) {
          const content = await original(piece.file);
          const name = agent.name(piece, id, i === 0).replace(/\.zst$/, "");
          const safe = name
            .split("/")
            .map((part) => ctx.safeFileName(part))
            .join("/");
          if (content) files[`original/${safe}.zst`] = content;
        }
      }
      // What agents have cleaned up by now stays as it was stored.
      const before = withAgents.read(stored?.body ?? "");
      const isStored = new Set(stored?.files.map(({ path }) => path));
      const earlier = before.agents.filter(({ file }) => !(file in files) && isStored.has(file));
      const isResumed = session.isCut === true && before.text !== "";
      const count = agents.length + earlier.length;
      return {
        title: isResumed ? stored!.title : session.title,
        meta: {
          agent: agent.id,
          date: (isResumed && stored!.meta.date) || session.started,
          updated: session.updated,
          directory: session.directory,
          model: session.model,
          ...(count > 0 && { agents: count }),
        },
        body: withAgents.body(
          isResumed ? resume(before.text, session.text) : session.text,
          agents,
          earlier,
        ),
        files,
        // Claude Code deletes large outputs after some weeks, also of a session that goes on.
        keepsFiles: true,
      };
    },
  };
}

export default defineCollector((ctx) => {
  for (const agent of AGENTS) ctx.source(sourceFor(agent, ctx));
});
