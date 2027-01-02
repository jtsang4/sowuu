import { randomUUID } from "node:crypto";
import { defineCollector, SourceError } from "@sowuu/sdk";
import type { CollectorContext, SourceContent, SourceDefinition } from "@sowuu/sdk";
import { hash, rawSection } from "./convert.ts";
import { entriesOf } from "./details.ts";
import { placeOf, readInput } from "./input.ts";
import type { Input } from "./input.ts";
import { open } from "./state.ts";
import type { Sample } from "./state.ts";

const titles = { web: "Web address", file: "File", program: "Program output" };
const setup = "Your agent connects one. Tell it what to keep up to date, and it says what came in.";
const changed = {
  web: "The page has changed. Ask one of your agents to repair it.",
  file: "The file has changed. Ask one of your agents to repair it.",
  program: "The program’s output has changed. Ask one of your agents to repair it.",
};
const missing = "This source has not been approved on this device. Ask an agent to set it up here.";
const unreachable =
  "The source could not be read. Check that it is still available on this device.";

function source(ctx: CollectorContext, kind: Input["kind"]): SourceDefinition {
  const batches = new Map<string, Map<string, SourceContent>>();
  return {
    id: kind,
    title: titles[kind],
    description: setup,
    setup: "Collect in Sowuu what is new in this page, file or program: …",
    writes: "personal-source",
    relation: "followed",
    interval: 3600,
    params: {
      name: {
        type: "string",
        required: true,
        hidden: true,
        label: "Source name",
        description: "The name of what you approved with your agent on this device",
      },
    },
    async changes({ params, cursor, signal }) {
      const name = params.name as string;
      const db = open(await ctx.localDir(), name);
      const saved = db.source;
      const live = saved?.live;
      const hint = `sowuu run ~/sowuu/skills/personal-sources/scripts/sample.ts --name ${name}`;
      if (!saved || !live || live.device !== ctx.device.id || saved.input.kind !== kind)
        throw new SourceError(missing, "sowuu skills personal-sources");

      // Sowuu returns the receipt only after storing every entry. A crash replays the same batch.
      if (live.pending && cursor === live.pending.receipt) {
        live.good = live.pending.sample;
        live.forms = [...new Set([...live.forms, ...live.good.forms])];
        delete live.pending;
        delete live.failed;
        db.save(saved);
        return { items: [] };
      }
      if (!live.pending) {
        let text: string | string[];
        try {
          text = await readInput(saved.input, name, ctx.secrets, saved.context, signal);
        } catch (error) {
          signal.throwIfAborted();
          const { message, cause } = error as Error;
          const unread = [message, (cause as Error | undefined)?.message]
            .filter(Boolean)
            .join(": ");
          if (unread !== live.unread) db.save({ ...saved, live: { ...live, unread } });
          throw new SourceError(unreachable, hint);
        }
        signal.throwIfAborted();
        let sample: Sample;
        const details = { ...live.good.details, ...live.failed?.details };
        try {
          sample = { text, ...(await entriesOf(saved, live.code, text, details, live, signal)) };
        } catch (error) {
          delete live.unread;
          live.failed ??= { text, reason: (error as Error).message.slice(0, 300) };
          live.failed.details = details;
          db.save(saved);
          throw new SourceError(changed[kind], hint);
        }
        signal.throwIfAborted();
        const isSame = (["text", "rows"] as const).every(
          (key) => JSON.stringify(sample[key]) === JSON.stringify(live.good[key]),
        );
        if (!isSame || live.failed || live.unread) {
          delete live.unread;
          live.pending = { receipt: randomUUID(), sample };
          db.save(saved);
        }
      }

      const found = new Map<string, SourceContent>();
      const idOf = (key: string) => live.prefix + "/" + ctx.safeId(key);
      const items = (live.pending?.sample ?? live.good).rows.map((row) => {
        const id = idOf(row.id);
        const entry = {
          title: row.title,
          meta: {
            source: name,
            from: placeOf(saved.input),
            reference: row.id,
            ...(row.date && { date: row.date }),
            ...(row.unread && { incomplete: true }),
          },
          body: [
            `External material · ${name} · Reference ${row.id}`,
            ...(row.unread
              ? ["Incomplete: only what the list says. The rest could not be read yet."]
              : []),
            ...(row.body ? [row.body] : []),
            ...(row.raw ? [rawSection(row.raw)] : []),
          ].join("\n\n"),
        };
        found.set(id, entry);
        return { id, version: hash(JSON.stringify(entry)) };
      });
      batches.set(name, found);
      const deleted = live.good.rows.map((row) => idOf(row.id)).filter((id) => !found.has(id));
      return { items, deleted, ...(live.pending && { cursor: live.pending.receipt, more: true }) };
    },
    async fetch({ params, id, stored }) {
      const entry = batches.get(params.name as string)?.get(id);
      if (!entry) throw new Error("The source changed during collection. Try again.");
      if (!stored) return entry;
      const previous = JSON.stringify({
        title: stored.title,
        meta: stored.meta,
        body: stored.body,
      });
      return {
        ...entry,
        keepsFiles: true,
        files: { [`original/${hash(previous)}.json`]: previous },
      };
    },
    local: {
      async describe({ params }) {
        const name = params.name as string;
        const saved = open(await ctx.localDir(), name).source;
        if (!saved?.live || saved.live.device !== ctx.device.id || saved.input.kind !== kind)
          return [];
        const { input } = saved;
        if (input.kind === "web")
          return [input.header ? `${input.url} (${input.header})` : input.url];
        if (input.kind === "file") return [input.path];
        return [
          [input.path, ...input.args].join(" "),
          ...(input.more ?? []).map((args) => [input.path, ...args].join(" ")),
          ...(input.detail ? [[input.path, ...input.detail].join(" ")] : []),
        ];
      },
      async forget({ params }) {
        const name = params.name as string;
        const db = open(await ctx.localDir(), name);
        if (db.source) db.forget();
      },
    },
  };
}

export default defineCollector((ctx) => {
  for (const kind of ["web", "file", "program"] as const) ctx.source(source(ctx, kind));
});
