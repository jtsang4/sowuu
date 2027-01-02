import { defineTypes } from "@sowuu/sdk";

export default defineTypes((ctx) => {
  ctx.type({
    id: "report",
    title: "Report",
    plural: "Reports",
    filters: ["date", "device"],
  });
});
