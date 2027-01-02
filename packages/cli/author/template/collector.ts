import { createHash } from "node:crypto";
import { defineCollector } from "@sowuu/sdk";
import type { SourceContent } from "@sowuu/sdk";
import { rows } from "./rows.ts";

export default defineCollector((ctx) => {
  const found = new Map<string, SourceContent>();
  ctx.source({
    id: "list",
    title: "{{title}}",
    interval: 3600,
    relation: "followed",
    writes: "{{id}}",

    async changes({ signal }) {
      const list = await rows(ctx, signal);
      if (!list.length) throw new Error("The list is empty. Check the source format.");
      found.clear();
      const items = list.map(({ key, title, date, body }) => {
        if (!key?.trim() || !title?.trim() || !body?.trim() || !Number.isFinite(Date.parse(date))) {
          throw new Error("Check each row for a key, title, body and ISO date.");
        }
        const id = ctx.safeId(key);
        if (found.has(id))
          throw new Error("Duplicate key. Check how the source identifies each row.");
        const content = { title, meta: { date }, body };
        found.set(id, content);
        const version = createHash("sha256").update(JSON.stringify(content)).digest("hex");
        return { id, version };
      });
      return { items };
    },

    async fetch({ id }) {
      return found.get(id) ?? null;
    },
  });
});
