/** Runs the official Svelte checker for agents over every component: `pnpm check:svelte [files]` */
import { execFile } from "node:child_process";
import { globSync, readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { runInNewContext } from "node:vm";

const root = join(import.meta.dirname, "..");
const manifest = join(root, "node_modules/@sveltejs/mcp/package.json");
const { bin } = JSON.parse(readFileSync(manifest, "utf8")) as { bin: Record<string, string> };
const tool = join(dirname(manifest), Object.values(bin)[0] as string);
const run = promisify(execFile);
/** For each component, the tool first downloads a list of documents that checking does not need. */
const OFFLINE = "data:text/javascript,globalThis.fetch = async () => Response.json({})";

const given = process.argv.slice(2);
const files = given.length
  ? given
  : globSync("{packages,apps,extensions}/*/src/**/*.svelte", { cwd: root });
let failed = 0;

async function check(file: string): Promise<void> {
  const command = ["svelte-autofixer", join(root, file), "--svelte-version", "5.63.0"];
  const args = ["--import", OFFLINE, tool, ...command];
  const { stdout } = await run(process.execPath, args);
  // The tool prints an object as JavaScript, not as JSON.
  const { issues, suggestions } = runInNewContext(`(${stdout.slice(stdout.indexOf("{"))})`) as {
    issues: string[];
    suggestions: string[];
  };
  if (issues.length > 0) failed++;
  for (const issue of issues) console.log(`${file}\n  ${issue}\n`);
  for (const suggestion of suggestions) console.log(`${file}\n  (suggestion) ${suggestion}\n`);
}

const queue = [...files];
const workers = Array.from({ length: Math.max(1, availableParallelism() - 2) }, async () => {
  for (let file = queue.shift(); file; file = queue.shift()) await check(file);
});
await Promise.all(workers);
console.log(`${files.length} components, ${failed} with issues`);
process.exitCode = failed > 0 ? 1 : 0;
