import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { defineCollector } from "@sowuu/sdk";
import type { CollectorContext, SourceDefinition, StoredContent } from "@sowuu/sdk";
import type { Adapter } from "./adapter.ts";
import { agentFile, withAgents } from "./agents.ts";
import { antigravity } from "./antigravity.ts";
import { claude } from "./claude.ts";
import { codex } from "./codex.ts";
import { droid } from "./droid.ts";
import { original, placesFor, recordsOf } from "./files.ts";
import type { Piece } from "./files.ts";
import { grok } from "./grok.ts";
import { kimi } from "./kimi.ts";
import { noteMissing } from "./expiry.ts";
import { confirmed, onlyTyped } from "./history.ts";
import type { Typed } from "./history.ts";
import { KNOWN } from "./known.ts";
import type { AgentId } from "./known.ts";
import { pi } from "./pi.ts";
import { isObject, resumed, saidIn } from "./session.ts";
import type { Session, Whole } from "./session.ts";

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
    description: "Only when conversations are stored elsewhere",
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
const FORM = 3;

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

const DAY = 24 * 3_600_000;

const pick = ({ title, meta, body }: StoredContent) => ({ title, meta, body });

function sourceFor(agent: AgentId, ctx: CollectorContext): SourceDefinition {
  const { title } = KNOWN[agent];
  const adapter = ADAPTERS[agent];
  let found = new Map<string, { id: string; pieces: Piece[] }>();
  /** What the user typed in each conversation, also in those that the agent has deleted. */
  let typed = new Map<string, Typed[]>();
  /** Those of them that the program of the agent deleted because of their age. */
  let expired = new Map<string, Typed[]>();
  /** By directory. Many conversations have the same one, and a look at some places on the disk is slow. */
  const places = new Map<string | null, { isThere: boolean; project: string | null }>();
  function projectIn({ directory, repository }: Session, stored: StoredContent | null) {
    if (repository) return ctx.folderName(directory ?? "", repository) || null;
    let place = places.get(directory);
    if (!place) {
      place = {
        isThere: directory !== null && existsSync(directory),
        project: directory && ctx.folderName(directory),
      };
      places.set(directory, place);
    }
    const { project, directory: before } = stored?.meta ?? {};
    // A worktree that was deleted does not say any more what it belonged to.
    const isKept = typeof project === "string" && directory === before && !place.isThere;
    return isKept ? project : place.project;
  }
  const prefix = `agent-session/${agent}`;
  /** Each ID begins with the device. */
  const own = `${ctx.device.slug}/`;
  /** What Sowuu has, and the agent has deleted. */
  async function onlyStored(): Promise<string[]> {
    const all = await ctx.resources.list(`${prefix}/${ctx.device.slug}`);
    const ids = all.map(({ uri }) => uri.slice(uri.lastIndexOf("/") + 1));
    return ids.filter((id) => !found.has(id));
  }
  /** What the user deleted must not come back from the input history. */
  async function whatExpired(directories: string[], isPart: Set<string>) {
    const days = (await adapter.keeps?.(directories)) ?? null;
    if (days === null) return new Map<string, Typed[]>();
    const isThere = (item: string) => found.has(item) || isPart.has(item);
    const { old = [], young = [] } = Object.groupBy(
      [...typed].filter(([item]) => !isThere(item)),
      // The transcript changed when the user typed this, or later. So the program deletes none that is younger.
      ([, lines]) => (Date.now() - Date.parse(lines.at(-1)!.at) > days * DAY ? "old" : "young"),
    );
    const byHand = noteMissing(
      await ctx.localDir(),
      agent,
      young.map(([item]) => item),
      isThere,
    );
    return new Map(old.filter(([item]) => !byHand.has(item)));
  }
  /** IDs already stored under `prefix`, cached once per `changes` cycle so `gone` does not list them one by one. */
  let elsewhere: Promise<Set<string>> | null = null;
  /** Whether it is there from the time when this device had another name. */
  async function isElsewhere(id: string): Promise<boolean> {
    elsewhere ??= ctx.resources
      .list(prefix)
      .then((all) => new Set(all.map(({ uri }) => uri.slice(uri.lastIndexOf("/") + 1))))
      .catch((error: unknown) => {
        elsewhere = null;
        throw error;
      });
    return (await elsewhere).has(id);
  }
  /** Reads the transcript that Sowuu kept, if it alone is enough. Its agents stay as they were stored. */
  async function fromStored(item: string): Promise<Whole | null> {
    const resource = await ctx.resources.read(`sowuu://personal/${prefix}/${item}`);
    if (!resource || !adapter.parse) return null;
    const records = await recordsOf(join(resource.dir, "original/session.jsonl.zst")).catch(
      () => null,
    );
    return records && { session: adapter.parse(records), agents: [] };
  }
  return {
    id: agent,
    title,
    description: `Your ${title} conversations, searchable from every device and agent`,
    params,
    interval: 120,
    relation: "own",
    writes: prefix,
    perDevice: true,

    async changes({ params: { directory }, cursor }) {
      const directories = typeof directory === "string" ? [directory] : adapter.directories;
      places.clear();
      elsewhere = null;
      const conversations = await adapter.find(directories);
      // An address can have only some characters.
      found = new Map([...conversations].map(([id, pieces]) => [ctx.safeId(id), { id, pieces }]));
      const absorbed = adapter.absorbed?.() ?? [];
      const parts = Map.groupBy(absorbed, ({ into }) => into);
      const isNewForm = !isObject(cursor) || cursor.form !== FORM;
      const isPart = new Set(absorbed.map(({ id }) => ctx.safeId(id)));
      const history = (await adapter.typed?.(directories)) ?? new Map<string, Typed[]>();
      typed = new Map([...history].map(([id, lines]) => [ctx.safeId(id), lines]));
      expired = await whatExpired(directories, isPart);
      const stored = isNewForm
        ? (await onlyStored()).filter((item) => !isPart.has(item) && !expired.has(item))
        : [];
      // Agents delete old transcripts by themselves. Keeping them is the point, so that is not reported.
      return {
        items: [
          ...[...found].map(([item, { id, pieces }]) => ({
            id: own + item,
            version: versionOf(
              pieces,
              parts.get(id)?.map((part) => part.id),
            ),
          })),
          ...[...expired].map(([item, lines]) => ({
            id: own + item,
            version: `${FORM}-typed-${hashOf(lines.map(({ at, text }) => `${at} ${text}`))}`,
          })),
          ...stored.map((item) => ({ id: own + item, version: `${FORM}-stored` })),
        ],
        absorbed: absorbed.map(({ id, into }) => ({
          id: own + ctx.safeId(id),
          into: own + ctx.safeId(into),
        })),
        cursor: { form: FORM },
      };
    },

    async fetch({ id: item, params: { keepOriginal }, stored, cleared }) {
      const name = item.slice(own.length);
      const conversation = found.get(name);
      const lines = typed.get(name) ?? [];
      const { id, pieces } = conversation ?? { id: "", pieces: [] };
      const before = withAgents.read(stored?.body ?? "");
      const marked = stored?.said?.length ? stored.said : null;
      const wasWhole = stored !== null && !stored.meta.partial;
      let whole = conversation
        ? await adapter.read(id, pieces)
        : wasWhole
          ? await fromStored(item)
          : null;
      if (!whole && stored && (wasWhole || !expired.has(name))) {
        const said = confirmed(marked ?? saidIn(before.text), lines);
        return { ...pick(stored), said, keepsFiles: true };
      }
      // The same for what they deleted in Sowuu.
      const isLost =
        expired.has(name) && !cleared && !(stored === null && (await isElsewhere(name)));
      whole ??= isLost ? { session: onlyTyped(lines, title), agents: [] } : null;
      if (!whole) return null;
      const { session, agents: all } = whole;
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
      const isStored = new Set(stored?.files.map(({ path }) => path));
      const earlier = before.agents.filter(({ file }) => !(file in files) && isStored.has(file));
      const isResumed = session.isCut === true && wasWhole && before.text !== "";
      const { text, said } = isResumed
        ? resumed({ text: before.text, said: marked }, session)
        : session;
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
          ...(!conversation && !wasWhole && { partial: true }),
        },
        said: confirmed(said, lines),
        body: withAgents.body(text, agents, earlier),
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
