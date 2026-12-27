import { createHash } from "node:crypto";
import { defineCollector } from "@sowuu/sdk";

interface Article {
  id: string;
  title?: string;
  url?: string;
  content_text?: string;
  date_published?: string;
}

const hash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

export default defineCollector((ctx) => {
  const found = new Map<string, Article>();

  ctx.source({
    id: "articles",
    title: "JSON feed",
    params: { url: { type: "string", label: "Address of the feed", required: true } },
    interval: 3600,
    relation: "followed",
    writes: "feed",

    async changes({ params, signal }) {
      const response = await fetch(params.url as string, { signal });
      if (!response.ok) throw new Error(`The website answered ${response.status}`);
      const { items } = (await response.json()) as { items: Article[] };
      return {
        items: items.map((article) => {
          const id = hash(`${params.url as string} ${article.id}`);
          found.set(id, article);
          return { id, version: hash(JSON.stringify(article)) };
        }),
      };
    },

    async fetch({ id }) {
      const { title, url, content_text, date_published } = found.get(id) as Article;
      return {
        title: title ?? url ?? id,
        meta: { url: url ?? null, date: date_published ?? null },
        body: content_text ?? "",
      };
    },
  });
});
