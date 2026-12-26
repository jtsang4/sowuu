import * as fs from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { zstdCompress, zstdDecompress } from "node:zlib";
import { defineBackend } from "@sowuu/sdk";
import type { Fields, SourceDefinition } from "@sowuu/sdk";
import { parseClaude } from "./claude.ts";
import { parseCodex } from "./codex.ts";
import type { Session } from "./session.ts";

const compress = promisify(zstdCompress);
const decompress = promisify(zstdDecompress);

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;
/** A conversation that is still going is saved at most this often. */
const ACTIVE = 10 * 60_000;
const QUIET = 2 * 60_000;

interface Agent {
  id: string;
  title: string;
  directories: string[];
  /** Files directly in these directories' subdirectories, or at any depth. */
  accepts: (relative: string) => boolean;
  parse: (lines: Iterable<unknown>) => Session;
}

const AGENTS: Agent[] = [
  {
    id: "claude-code",
    title: "Claude Code",
    directories: [join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "projects")],
    // Deeper files belong to subagents, whose results are part of the main conversation.
    accepts: (relative) => relative.split(/[\\/]/).length === 2,
    parse: parseClaude,
  },
  {
    id: "codex",
    title: "Codex",
    directories: ["sessions", "archived_sessions"].map((name) =>
      join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), name),
    ),
    accepts: () => true,
    parse: parseCodex,
  },
];

const params: Fields = {
  directory: {
    type: "string",
    label: "Directory",
    description: "Only when the sessions are not in the usual place",
  },
  keepOriginal: {
    type: "boolean",
    label: "Keep the complete original",
    description: "Compressed, including tool output. Without it only the readable text is kept.",
    default: true,
  },
};

function* jsonLines(text: string): Generator<unknown> {
  for (const line of text.split("\n")) {
    if (!line) continue;
    try {
      yield JSON.parse(line) as unknown;
    } catch {
      // The last line of a session that is still being written.
    }
  }
}

function sourceFor(agent: Agent, device: string): SourceDefinition {
  const found = new Map<string, string>();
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
      const items = new Map<string, string>();
      for (const dir of directories) {
        const names = await fs
          .readdir(dir, { recursive: true })
          .catch((error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return [];
            throw error;
          });
        for (const name of names) {
          const id = UUID.exec(basename(name))?.[0];
          if (!id || !/\.jsonl(\.zst)?$/.test(name) || !agent.accepts(name)) continue;
          const file = join(dir, name);
          const stat = await fs.stat(file).catch(() => null);
          const item = `${device}/${id}`;
          if (!stat?.isFile() || items.has(item)) continue;
          const active = Date.now() - stat.mtimeMs < QUIET;
          const version = active
            ? `active-${Math.floor(stat.mtimeMs / ACTIVE)}`
            : `${stat.size}-${Math.round(stat.mtimeMs)}`;
          items.set(item, version);
          found.set(item, file);
        }
      }
      // Agents delete old transcripts by themselves. Keeping them is the point, so that is not reported.
      return { items: [...items].map(([id, version]) => ({ id, version })) };
    },

    async fetch({ id, params: { keepOriginal } }) {
      const file = found.get(id);
      if (!file) return null;
      const raw = await fs.readFile(file);
      const packed = file.endsWith(".zst");
      const content = packed ? await decompress(raw) : raw;
      const session = agent.parse(jsonLines(content.toString("utf8")));
      if (session.turns === 0) return null;
      const files: Record<string, Uint8Array> = {};
      if (keepOriginal) files["original/session.jsonl.zst"] = packed ? raw : await compress(raw);
      return {
        title: session.title,
        meta: {
          agent: agent.id,
          device,
          date: session.started,
          updated: session.updated,
          directory: session.directory,
          model: session.model,
        },
        body: session.text,
        files,
      };
    },
  };
}

export default defineBackend((ctx) => {
  ctx.type({ id: "agent-session", title: "Agent session", plural: "Agent sessions" });
  for (const agent of AGENTS) ctx.source(sourceFor(agent, ctx.device.slug));
});
