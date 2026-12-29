import { defineScript } from "@sowuu/sdk/script";

// Replace this script, or delete it. Agents and people run it with `sowuu run <this file>`.
export default defineScript({
  description: "Lists what changed last.",
  input: { limit: { type: "number", default: 10, description: "How many" } },
  async run({ input, resources }) {
    const newest = await resources.list("{{id}}");
    for (const { title, uri } of newest.slice(0, input.limit as number)) {
      console.log(`${title}\n    ${uri}`);
    }
  },
});
