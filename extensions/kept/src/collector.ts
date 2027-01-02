/**
 * Fetches and stores copies. Scripts only say what is due: `changes` says which copies have something to do,
 * and `fetch` does it for one of them. What a check found is first written down on this device, and the copy
 * is then put together from that, so a crash at any point loses nothing.
 */
import { randomUUID } from "node:crypto";
import { defineCollector, linkKey, Unavailable } from "@sowuu/sdk";
import type {
  ChangesRequest,
  CollectorContext,
  Resource,
  ResourceChange,
  ResourceChanges,
  SourceContent,
} from "@sowuu/sdk";
import { addressesIn, withoutQuery } from "./address.ts";
import { checkedFiles, Copy, detailsOf, hashOf } from "./copy.ts";
import { read } from "./fetch.ts";
import type { Trouble } from "./fetch.ts";
import { describeScope, matchRule } from "./rules.ts";
import { isQuiet, isTime, State, troubleOf } from "./state.ts";
import type { Row } from "./state.ts";
import { CHECKS, dayOf, mergeChecks, sightings, stampOf } from "./versions.ts";

const uriOf = (id: string) => `sowuu://personal/kept/${id}`;

/** What the person chose on the page. Until then, a page that somebody only handed in is not checked. */
const checkingOf = (stored: Resource | null): string => (stored?.meta.checking === "" ? "" : "Off");

const mustCheck = (row: Row, stored: Resource | null, now: number): boolean =>
  row.due !== null || (checkingOf(stored) === "" && isTime(row, now));

/** Notices links named in any resource since the last check, regardless of folder or type. */
async function noteUses(state: State, ctx: CollectorContext): Promise<void> {
  if (state.isEmpty) return;
  const mark = state.get("usesMark");
  let batch: ResourceChanges;
  try {
    batch = await ctx.resources.changes({ since: mark ?? "now" });
  } catch {
    const { mark: fresh } = await ctx.resources.changes({ since: "now" });
    state.set("usesMark", fresh);
    return;
  }
  if (!mark) {
    state.set("usesMark", batch.mark);
    return;
  }
  const scan = async (items: ResourceChange[]) => {
    for (const { uri, time, change } of items) {
      if (change === "deleted" || uri.startsWith("sowuu://personal/kept/")) continue;
      const resource = await ctx.resources.read(uri);
      if (!resource) continue;
      const at = Math.max(resource.updated, time);
      for (const address of addressesIn(resource.body))
        state.use(ctx.safeId(linkKey(address)!), at);
      for (const [, id] of resource.body.matchAll(/\bkept\/([a-z0-9-]+)/g)) state.use(id!, at);
    }
  };
  await scan(batch.changes);
  const extra: ChangesRequest[] = [
    ...batch.rest.map((r) => r.request),
    ...batch.collected
      .filter((c) => c.origin.extension !== "kept" && (c.new > 0 || c.changed > 0 || c.back > 0))
      .map((c) => ({ prefix: c.type, since: batch.since })),
  ];
  for (const request of extra) {
    let next: ChangesRequest | undefined = request;
    for (let pages = 0; next && pages < 5; pages++) {
      const part = await ctx.resources.changes(next);
      await scan(part.changes);
      next = part.rest.length > 0 ? { prefix: request.prefix, since: part.mark } : undefined;
    }
  }
  state.set("usesMark", batch.mark);
}

export default defineCollector((ctx) => {
  let opened: State | undefined;
  const open = async () => (opened ??= new State(await ctx.localDir()));
  const reporting = new Set<string>();

  ctx.source({
    id: "pages",
    title: "Saved copies",
    description: "Checks the pages that you keep while they are in use",
    setup: "Keep a copy of this page in Sowuu: …",
    writes: "kept",
    relation: "followed",
    selective: true,
    interval: 4 * 3600,
    params: {
      program: {
        type: "string",
        hidden: true,
        label: "Program",
        description: "The program that reads the pages. Empty for public pages",
      },
    },

    async changes({ cursor, params }) {
      const state = await open();
      const program = typeof params.program === "string" ? params.program : "";
      if (program && !state.allowed(program)) {
        throw new Unavailable(
          `Permission to run \`${program}\` is not allowed on this device. Ask an agent to allow it again.`,
          "sowuu skills kept",
        );
      }
      const now = Date.now();
      // Everything was tried a moment ago. Now it is time to say who has to log in.
      if (typeof cursor === "string" && reporting.delete(cursor)) {
        for (const row of state.pages(program)) {
          const login = troubleOf(row)?.login;
          if (!login || isQuiet(row, now)) continue;
          if (checkingOf(await ctx.resources.read(uriOf(row.id))) !== "") continue;
          throw new Unavailable(`Log in again with \`${login}\``, `Run ${login}`);
        }
        return { items: [] };
      }
      await noteUses(state, ctx);
      const asked: string[] = [];
      const others: string[] = [];
      for (const row of state.pages(program)) {
        const stored = await ctx.resources.read(uriOf(row.id));
        if (stored) state.markStored(row.id);
        else if (row.stored) {
          // The person deleted it. If they bring it back, the checks go on.
          state.clear(row.id);
          continue;
        }
        const copy = new Copy(stored, state.found(row.id));
        if (row.due !== null) asked.push(row.id);
        else if (
          mustCheck(row, stored, now) ||
          copy.isBehind ||
          (stored && checkingOf(stored) === "" && isQuiet(row, now) && !detailsOf(stored).quiet)
        )
          others.push(row.id);
        else if (!stored && copy.versions.length === 0 && now - row.tried > 3600_000)
          state.forget(row.id);
      }
      const turn = randomUUID();
      reporting.add(turn);
      const items = [...asked, ...others].map((id) => ({ id, version: String(now) }));
      return { items, cursor: turn, more: true };
    },

    async fetch({ id, signal }): Promise<SourceContent | null> {
      const state = await open();
      const now = Date.now();
      const row = state.page(id);
      if (!row) return null;
      const stored = await ctx.resources.read(uriOf(id));
      const before = detailsOf(stored);
      const has = new Copy(stored, state.found(id));
      let failed = before.trouble ?? null;
      let note = before.note ?? "";
      let seen: string | undefined;

      if (mustCheck(row, stored, now)) {
        const latest = has.versions.findLast((v) => !v.handed);
        const text = has.textOf(latest) ?? undefined;
        const comments = has.commentsOf(latest);
        // What the server calls a text says something only while that text is here.
        const isTagged = latest !== undefined && latest.hash === row.tagged;
        const localDir = await ctx.localDir();
        let trouble: Trouble | null = null;
        const match = matchRule(row.url, localDir);
        const answer = await read(
          row.url,
          match,
          match ? state.allowed(match.consent) : undefined,
          {
            text,
            accept: row.accept === 1,
            ...(isTagged && { etag: row.etag, modified: row.modified }),
          },
          signal,
        );
        if ("trouble" in answer) trouble = answer.trouble;
        else if ("same" in answer) {
          if (latest) seen = latest.hash;
          else
            trouble = {
              kind: "failed",
              text: "The site says that nothing changed, but no text is here.",
            };
        } else {
          note = answer.partial ?? "";
          const all = answer.comments || (answer.partial ? comments : "");
          const isSame = answer.partial !== undefined && answer.text === text;
          seen = isSame ? latest!.hash : hashOf(answer.text, all);
          if (seen !== latest?.hash) state.remember(id, checkedFiles(now, answer.text, all));
          state.tag(id, seen, answer.etag, answer.modified);
        }
        if (seen) {
          const last = sightings(has.checks, []).at(-1);
          // One line for each local day says enough, and each line is a change that goes to all devices.
          if (last?.hash !== seen || dayOf(last.at) !== dayOf(new Date(now).toISOString())) {
            const line = `${stampOf(now)} ${seen}\n`;
            const own = state.found(id).get(CHECKS) ?? "";
            state.remember(id, { [CHECKS]: mergeChecks(own, line) });
          }
          failed = null;
        }
        if (trouble) {
          // If another device can still read it, the copy is fine.
          const latest = Date.parse(before.checked ?? "");
          const isCovered = !failed && latest > Math.max(row.ok + 1000, now - 30 * 3600_000);
          const isKnown = failed?.kind === trouble.kind && failed.device === ctx.device.name;
          if (!isKnown && !isCovered)
            failed = {
              ...trouble,
              device: ctx.device.name,
              since: new Date(now).toISOString(),
            };
        }
        state.checked(id, now, trouble);
      }

      const copy = new Copy(stored, state.found(id));
      for (const path of copy.dropped) state.drop(id, path);
      // Only a check that actually read the page turns automatic checking on.
      const checking = seen ? "" : checkingOf(stored);
      return copy.content(row.url, {
        checking,
        trouble: failed,
        note,
        quiet: checking === "" && row.due === null && isQuiet(row, now),
      });
    },

    local: {
      async describe({ params }) {
        const program = typeof params.program === "string" ? params.program : "";
        if (!program) return [];
        const localDir = await ctx.localDir();
        const state = await open();
        const path = state.allowed(program);
        if (!path) return [];
        const urls = state.pages(program).map((row) => withoutQuery(row.url));
        return [`${path} · ${describeScope(urls, program, localDir)}`];
      },
      async forget({ params }) {
        const program = typeof params.program === "string" ? params.program : "";
        if (!program) return;
        const state = await open();
        state.disallow(program);
      },
    },
  });
});
