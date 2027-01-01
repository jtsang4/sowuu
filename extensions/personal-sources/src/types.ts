import { defineTypes } from "@sowuu/sdk";

export default defineTypes((ctx) => {
  ctx.type({
    id: "personal-source",
    title: "Entry",
    plural: "Personal sources",
    filters: ["date", "source"],
  });
});
