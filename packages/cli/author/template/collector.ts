import { defineCollector } from "@sowuu/sdk";

// Gets the content. It runs only on the devices that the user chooses, and can use what they have.
export default defineCollector((ctx) => {
  // Replace this source. It shows the two questions that every source answers.
  ctx.source({
    id: "example",
    title: "{{title}}",
    interval: 3600,
    relation: "own",
    writes: "{{id}}",

    /** What exists, each with an ID and a version that changes only with the content. */
    async changes() {
      return { items: [{ id: ctx.safeId("Hello"), version: "1" }] };
    },

    /** The content of one item. Sowuu asks only when the version is new. */
    async fetch({ id }) {
      return { title: "Hello", meta: { date: "2026-01-01" }, body: `This is the item ${id}.` };
    },
  });
});
