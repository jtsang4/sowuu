import { createHash } from "node:crypto";
import { defineCollector } from "@sowuu/sdk";
import type { CollectorContext, SourceDefinition } from "@sowuu/sdk";
import type { Adapter } from "./adapter.ts";
import { agentFile, withAgents } from "./agents.ts";
import { antigravity } from "./antigravity.ts";
import { claude } from "./claude.ts";
import { codex } from "./codex.ts";
import { droid } from "./droid.ts";
import { original } from "./files.ts";
import type { Piece } from "./files.ts";
import { grok } from "./grok.ts";
import { kimi } from "./kimi.ts";
import { KNOWN } from "./known.ts";
import type { AgentId } from "./known.ts";
import { pi } from "./pi.ts";
import { projectOf } from "./project.ts";
import { resume } from "./session.ts";

/** A conversation that is still going is saved at most this often. */
const ACTIVE = 10 * 60_000;
const QUIET = 2 * 60_000;

const ADAPTERS: Record<AgentId, Adapter> = {
  "claude-code": claude,
  codex,
  antigravity,
  droid,
  grok,
  "kimi-code": kimi,
  pi,
};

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

/** Another number collects every conversation once more, after a change of what is stored for it. */
const FORM = 2;

/** Changes with any of the files. */
function versionOf(pieces: Piece[]): string {
  const last = Math.max(...pieces.map(({ time }) => time));
  if (Date.now() - last < QUIET) return `${FORM}-active-${Math.floor(last / ACTIVE)}`;
  const all = pieces.map(({ name, size, time }) => `${name} ${size}-${Math.round(time)}`).sort();
  return `${FORM}-${createHash("sha256").update(all.join("\n")).digest("hex").slice(0, 20)}`;
}

function sourceFor(agent: AgentId, ctx: CollectorContext): SourceDefinition {
  const { title } = KNOWN[agent];
  const adapter = ADAPTERS[agent];
  let found = new Map<string, Piece[]>();
  return {
    id: agent,
    title,
    description: `Your ${title} conversations, searchable from every device and agent`,
    params,
    interval: 120,
    relation: "own",
    writes: `agent-session/${agent}`,
    perDevice: true,

    async changes({ params: { directory } }) {
      const directories = typeof directory === "string" ? [directory] : adapter.directories;
      found = await adapter.find(directories);
      // Agents delete old transcripts by themselves. Keeping them is the point, so that is not reported.
      return {
        items: [...found].map(([id, pieces]) => ({
          id: `${ctx.device.slug}/${id}`,
          version: versionOf(pieces),
        })),
        absorbed: (adapter.absorbed?.() ?? []).map(({ id, into }) => ({
          id: `${ctx.device.slug}/${id}`,
          into: `${ctx.device.slug}/${into}`,
        })),
      };
    },

    async fetch({ id: item, params: { keepOriginal }, stored }) {
      const id = item.slice(item.indexOf("/") + 1);
      const pieces = found.get(id);
      if (!pieces) return null;
      const { session, agents: all } = await adapter.read(id, pieces);
      const agents = all.filter((run) => run.session.text);
      if (session.turns === 0 && agents.length === 0) return null;
      const files: Record<string, string | Uint8Array> = {};
      for (const run of agents) files[agentFile(run)] = withAgents.text(run);
      if (keepOriginal) {
        for (const [i, piece] of pieces.entries()) {
          const content = await original(piece);
          const name = adapter.name(piece, id, i === 0).replace(/\.zst$/, "");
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
          agent,
          date: (isResumed && stored!.meta.date) || session.started,
          updated: session.updated,
          directory: session.directory,
          project: projectOf(session.directory, session.repository),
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
  for (const agent of Object.keys(KNOWN) as AgentId[]) ctx.source(sourceFor(agent, ctx));
});
