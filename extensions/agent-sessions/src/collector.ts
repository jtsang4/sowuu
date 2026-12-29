import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { defineCollector } from "@sowuu/sdk";
import type { CollectorContext, SourceDefinition, StoredContent } from "@sowuu/sdk";
import type { Adapter } from "./adapter.ts";
import { agentFile, withAgents } from "./agents.ts";
import { antigravity } from "./antigravity.ts";
import { claude } from "./claude.ts";
import { codex } from "./codex.ts";
import { droid } from "./droid.ts";
import { original, placesFor } from "./files.ts";
import type { Piece } from "./files.ts";
import { grok } from "./grok.ts";
import { kimi } from "./kimi.ts";
import { KNOWN } from "./known.ts";
import type { AgentId } from "./known.ts";
import { pi } from "./pi.ts";
import { projectOf } from "./project.ts";
import { resume } from "./session.ts";
import type { Session } from "./session.ts";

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

const hashOf = (lines: string[]) =>
  createHash("sha256").update(lines.toSorted().join("\n")).digest("hex").slice(0, 20);

/** Changes with any of the files. `parts`: other conversations that are now in this one. */
function versionOf(pieces: Piece[], parts: string[] = []): string {
  const last = Math.max(...pieces.map(({ time }) => time));
  if (Date.now() - last < QUIET) {
    // Sowuu deletes the resource of a part as soon as it has this one, so that cannot wait.
    return `${FORM}-active-${Math.floor(last / ACTIVE)}-${hashOf(parts)}`;
  }
  const lines = pieces.map(({ name, size, time, about = "" }) =>
    [name, `${size}-${Math.round(time)}`, about].join(" ").trimEnd(),
  );
  return `${FORM}-${hashOf(lines)}`;
}

function sourceFor(agent: AgentId, ctx: CollectorContext): SourceDefinition {
  const { title } = KNOWN[agent];
  const adapter = ADAPTERS[agent];
  let found = new Map<string, { id: string; pieces: Piece[] }>();
  /** By directory. Many conversations have the same one, and a look at some places on the disk is slow. */
  const places = new Map<string | null, { isThere: boolean; project: string | null }>();
  function projectIn({ directory, repository }: Session, stored: StoredContent | null) {
    if (repository) return projectOf(directory, repository);
    let place = places.get(directory);
    if (!place) {
      place = {
        isThere: directory !== null && existsSync(directory),
        project: projectOf(directory),
      };
      places.set(directory, place);
    }
    const { project, directory: before } = stored?.meta ?? {};
    // A worktree that was deleted does not say any more what it belonged to.
    const isKept = typeof project === "string" && directory === before && !place.isThere;
    return isKept ? project : place.project;
  }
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
      places.clear();
      const conversations = await adapter.find(directories);
      // An address can have only some characters.
      found = new Map([...conversations].map(([id, pieces]) => [ctx.safeId(id), { id, pieces }]));
      const absorbed = adapter.absorbed?.() ?? [];
      const parts = Map.groupBy(absorbed, ({ into }) => into);
      // Agents delete old transcripts by themselves. Keeping them is the point, so that is not reported.
      return {
        items: [...found].map(([item, { id, pieces }]) => ({
          id: `${ctx.device.slug}/${item}`,
          version: versionOf(
            pieces,
            parts.get(id)?.map((part) => part.id),
          ),
        })),
        absorbed: absorbed.map(({ id, into }) => ({
          id: `${ctx.device.slug}/${ctx.safeId(id)}`,
          into: `${ctx.device.slug}/${ctx.safeId(into)}`,
        })),
      };
    },

    async fetch({ id: item, params: { keepOriginal }, stored }) {
      const conversation = found.get(item.slice(item.indexOf("/") + 1));
      if (!conversation) return null;
      const { id, pieces } = conversation;
      const { session, agents: all } = await adapter.read(id, pieces);
      const agents = all.filter((run) => run.session.text);
      if (session.turns === 0 && agents.length === 0) return null;
      const files: Record<string, string | Uint8Array> = {};
      for (const run of agents) files[agentFile(run)] = withAgents.text(run);
      if (keepOriginal) {
        const placeOf = placesFor((name) => ctx.safeFileName(name));
        for (const piece of pieces) {
          const content = await original(piece);
          if (content) files[placeOf(adapter.name(piece, id))] = content;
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
          project: projectIn(session, stored),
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
