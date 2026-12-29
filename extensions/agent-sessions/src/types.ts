import { defineTypes } from "@sowuu/sdk";

export default defineTypes((ctx) => {
  ctx.type({
    id: "agent-session",
    title: "Agent session",
    plural: "Agent sessions",
    filters: ["date", "device", "directory", "model"],
  });
});
