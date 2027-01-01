import { defineTypes } from "@sowuu/sdk";

export default defineTypes((ctx) => {
  ctx.type({
    id: "question",
    title: "Question",
    plural: "Questions",
    filters: ["date", "status"],
    overview: { status: ["open"] },
  });
});
