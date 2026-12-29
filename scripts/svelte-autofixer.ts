/** Runs the official Svelte checker for agents over every component: `pnpm check:svelte [files]` */
import { globSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = join(import.meta.dirname, "..");
/** Checking does not need the documentation index that the tool otherwise fetches. */
globalThis.fetch = async () => Response.json({});

const { svelteAutofixer } = await import("@sveltejs/mcp");

const given = process.argv.slice(2);
const files = given.length
  ? given
  : globSync("{packages,apps,extensions}/*/src/**/*.svelte", { cwd: root });
let failed = 0;

for (const file of files) {
  const fullPath = resolve(root, file);
  const { issues, suggestions } = await svelteAutofixer({
    code: readFileSync(fullPath, "utf8"),
    desired_svelte_version: "5.63.0",
    filename: fullPath,
  });
  if (issues.length > 0) failed++;
  for (const issue of issues) console.log(`${file}\n  ${issue}\n`);
  for (const suggestion of suggestions) console.log(`${file}\n  (suggestion) ${suggestion}\n`);
}

console.log(`${files.length} components, ${failed} with issues`);
process.exitCode = failed > 0 ? 1 : 0;
