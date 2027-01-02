import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { join } from "node:path";

/** An extension that goes on only with the words that the user approved. */
export function writeSign(dir: string) {
  const repo = join(dir, "sign");
  const file = join(dir, "sign.txt");
  fs.mkdirSync(repo);
  const sowuu = {
    title: "Sign",
    description: "Watches a sign.",
    api: 1,
    collector: "collector.ts",
    owns: ["sign"],
  };
  const pkg = { name: "sign", version: "1.0.0", type: "module", sowuu };
  fs.writeFileSync(join(repo, "package.json"), JSON.stringify(pkg));
  fs.writeFileSync(
    join(repo, "collector.ts"),
    `import { readFileSync } from "node:fs";
import { defineCollector, Unavailable } from "@sowuu/sdk";
export default defineCollector((ctx) => ctx.source({
  id: "words", title: "Sign at the gate", interval: 3600, relation: "own", writes: "sign",
  params: { words: { type: "text", label: "Words on the sign" } },
  summary: ["Does every hour what the sign says: {words}"],
  async changes({ params }) {
    const words = readFileSync(${JSON.stringify(file)}, "utf8");
    if (words !== params.words) throw new Unavailable("The sign says something else", undefined, { words });
    return { items: [] };
  },
  async fetch() { return null; },
}));`,
  );
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "one");
  return { source: `git:file://${repo}`, says: (words: string) => fs.writeFileSync(file, words) };
}
