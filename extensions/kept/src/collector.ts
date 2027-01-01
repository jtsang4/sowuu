/**
 * Fetches and stores copies. Scripts only say what is due: `changes` says which copies have something to do,
 * and `fetch` does it for one of them. What a check found is first written down on this device, and the copy
 * is then put together from that, so a crash at any point loses nothing.
 */
import { randomUUID } from "node:crypto";
import { defineCollector, Unavailable } from "@sowuu/sdk";
import type { Resource, SourceContent } from "@sowuu/sdk";
import { addressesIn, keyOf } from "./address.ts";
import { checkedFiles, Copy, detailsOf, hashOf } from "./copy.ts";
import { read } from "./fetch.ts";
import type { Trouble } from "./fetch.ts";
import { matchRule } from "./rules.ts";
import { isQuiet, isTime, State, troubleOf } from "./state.ts";
import type { Row } from "./state.ts";
import { CHECKS, mergeChecks, sightings, stampOf } from "./versions.ts";

const uriOf = (id: string) => `sowuu://personal/kept/${id}`;

/** What the person chose on the page. Until then, a page that somebody only handed in is not checked. */
const checkingOf = (stored: Resource | null): string => (stored?.meta.checking === "" ? "" : "Off");

const mustCheck = (row: Row, stored: Resource | null, now: number): boolean =>
  row.due !== null || (checkingOf(stored) === "" && isTime(row, now));

export default defineCollector((ctx) => {
  let opened: State | undefined;
  const open = async () => (opened ??= new State(await ctx.localDir()));
  const reporting = new Set<string>();

  ctx.source({
    id: "pages",
    title: "Saved copies",
    description: "Checks the pages that you keep while they are in use",
    writes: "kept",
    relation: "followed",
    interval: 4 * 3600,
    params: {
      program: {
        type: "string",
        label: "Program",
        description: "The program that reads the pages. Empty for public pages",
      },
    },

    async changes({ cursor, params }) {
      const state = await open();
      const pages = state.pages(typeof params.program === "string" ? params.program : "");
      const now = Date.now();
      // Everything was tried a moment ago. Now it is time to say who has to log in.
      if (typeof cursor === "string" && reporting.delete(cursor)) {
        for (const row of pages) {
          const login = troubleOf(row)?.login;
          if (!login || isQuiet(row, now)) continue;
          if (checkingOf(await ctx.resources.read(uriOf(row.id))) !== "") continue;
          throw new Unavailable(`Log in again with \`${login}\``, `Run ${login}`);
        }
        return { items: [] };
      }
      const asked: string[] = [];
      const others: string[] = [];
      for (const row of pages) {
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

      if (mustCheck(row, stored, now)) {
        const latest = has.versions.findLast((v) => !v.handed);
        const text = has.textOf(latest) ?? undefined;
        const comments = has.commentsOf(latest);
        // What the server calls a text says something only while that text is here.
        const isTagged = latest !== undefined && latest.hash === row.tagged;
        const localDir = await ctx.localDir();
        let trouble: Trouble | null = null;
        let seen: string | undefined;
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
          // One line for each day says enough, and each line is a change that goes to all devices.
          if (
            last?.hash !== seen ||
            last.at.slice(0, 10) !== new Date(now).toISOString().slice(0, 10)
          ) {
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
      return copy.content(row.url, {
        checking: row.due === null ? checkingOf(stored) : "",
        trouble: failed,
        note,
        quiet: row.due === null && isQuiet(row, now),
      });
    },
  });

  ctx.processor({
    id: "uses",
    title: "Notices which copies are in use",
    watches: ["agent-session", "note", "todo"],
    async run({ changed }) {
      const state = await open();
      if (state.isEmpty) return [];
      for (const { uri, updated, deleted } of changed) {
        const body = deleted ? "" : ((await ctx.resources.read(uri))?.body ?? "");
        for (const address of addressesIn(body)) state.use(ctx.safeId(keyOf(address)), updated);
        for (const [, id] of body.matchAll(/\bkept\/([a-z0-9-]+)/g)) state.use(id!, updated);
      }
      return [];
    },
  });
});
