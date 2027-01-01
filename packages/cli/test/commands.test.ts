import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { createInterface } from "node:readline";
import { afterAll, expect, test } from "vite-plus/test";
import { OUTSIDE } from "../src/dev.ts";

const REPOSITORY = join(import.meta.dirname, "../../..");
const CLI = join(import.meta.dirname, "../dist/main.mjs");
const RUNNER = join(import.meta.dirname, "commands.mjs");
const dir = fs.mkdtempSync(join(tmpdir(), "sowuu-commands-"));
const trialDir = join(dir, "probe-ext");

fs.mkdirSync(trialDir, { recursive: true });
fs.writeFileSync(
  join(trialDir, "package.json"),
  JSON.stringify({
    name: "probe-ext",
    version: "0.1.0",
    sowuu: { title: "Probe", api: 1, owns: [] },
  }),
);

const worker = spawn(process.execPath, [RUNNER, CLI], {
  env: { ...process.env, SOWUU_HOME: join(dir, "home"), HOME: dir },
  stdio: ["pipe", "pipe", "inherit"],
});
const answers = createInterface({ input: worker.stdout })[Symbol.asyncIterator]();

async function ask(
  cwd: string,
  args: string[],
): Promise<{ code: number; out: string; err: string }> {
  worker.stdin.write(`${JSON.stringify({ cwd, args, input: "" })}\n`);
  const { value } = await answers.next();
  return JSON.parse(value as string) as { code: number; out: string; err: string };
}

afterAll(async () => {
  worker.stdin.end();
  await new Promise((resolve) => worker.once("close", resolve));
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const ROOTS = ["packages", "extensions", "apps", "docs", "skills", "README.md"];
const SKIP_DIRS = new Set(["node_modules", "dist", "out", ".git", "test"]);

function walk(path: string, files: string[]): void {
  if (!fs.existsSync(path)) return;
  const stat = fs.statSync(path);
  if (stat.isFile()) {
    if (/\.(ts|js|mjs|svelte|md|json)$/.test(path) && !path.endsWith(".test.ts")) files.push(path);
    return;
  }
  for (const entry of fs.readdirSync(path)) {
    if (SKIP_DIRS.has(entry)) continue;
    walk(join(path, entry), files);
  }
}

interface Mention {
  dev: boolean;
  tokens: string[];
  where: string;
  raw: string;
}

/**
 * Extracts `sowuu …` CLI invocations from code blocks, inline backticks, and user-facing strings.
 * Leaves plain prose like "sowuu in a terminal" out while catching every command in messages, skills, and docs.
 */
function collectMentions(): Mention[] {
  const files: string[] = [];
  for (const root of ROOTS) walk(join(REPOSITORY, root), files);

  const mentions: Mention[] = [];
  const addSnippet = (snippet: string, where: string) => {
    // Split chained shell commands (&&, ||, |, ;) and examine any part that starts with sowuu.
    for (const part of snippet.split(/(?:&&|\|\||[|;\n])/)) {
      const cleaned = part.trim().replace(/^(?:[$>]\s+|npx\s+(?:--yes|-y)\s+|bunx\s+)/, "");
      if (!/^sowuu(?:\s|$)/.test(cleaned)) continue;
      // Ignore shell comments and template expressions after the command words.
      const beforeComment = cleaned.replace(/\s+#.*$/, "").trim();
      const rawTokens = beforeComment.split(/\s+/).slice(1);
      // Skip leading global flags (--json, -V, --help).
      while (rawTokens[0]?.startsWith("-")) rawTokens.shift();
      if (rawTokens.length === 0) continue;
      const dev = rawTokens[0] === "dev";
      const rest = dev ? rawTokens.slice(1) : rawTokens;
      while (rest[0]?.startsWith("-")) rest.shift();
      if (rest.length === 0) continue;
      // Take lowercase command-like tokens (stopping at placeholders, paths, URLs, or template syntax).
      const words: string[] = [];
      for (const tok of rest) {
        if (!/^[a-z][a-z0-9-]*$/.test(tok)) break;
        words.push(tok);
        if (words.length === 2) break;
      }
      if (words.length === 0) continue;
      mentions.push({ dev, tokens: words, where, raw: beforeComment });
    }
  };

  for (const file of files) {
    const rel = relative(REPOSITORY, file);
    const text = fs.readFileSync(file, "utf8");
    const isDoc = file.endsWith(".md");

    if (isDoc) {
      let inFence = false;
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        if (line.trim().startsWith("```")) {
          inFence = !inFence;
          continue;
        }
        const where = `${rel}:${i + 1}`;
        if (inFence || /^ {4,}sowuu\b/.test(line)) {
          addSnippet(line, where);
        } else {
          for (const [, code] of line.matchAll(/`([^`]+)`/g)) {
            if (code) addSnippet(code, where);
          }
        }
      }
    } else {
      // Source files (.ts, .svelte, .json): check inline backticks inside strings AND command-like quoted strings.
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        const where = `${rel}:${i + 1}`;
        // Match inline backticks inside template literals (`... \`sowuu ...\` ...`) and whole-template commands.
        for (const [, inner] of line.matchAll(/\\`([^`\n]+)\\`/g)) {
          if (inner) addSnippet(inner, where);
        }
        for (const [, code] of line.matchAll(/`([^`\n]*\bsowuu\s+[^`\n]*)`/g)) {
          if (!code) continue;
          if (/^\s*sowuu\s+/.test(code)) addSnippet(code, where);
          for (const [, cmd] of code.matchAll(
            /(?:^|[.:]\s+|\b(?:with|run|try)\s+)(sowuu\s+[a-z][a-z0-9-]*(?:\s+[a-z][a-z0-9-]*)?)/gi,
          )) {
            if (cmd && /^sowuu\s/.test(cmd)) addSnippet(cmd, where);
          }
        }
        // Also catch backticked commands inside double/single-quoted strings (e.g. "run `sowuu dev pause` first")
        for (const [, g1, g2] of line.matchAll(
          /"([^"\n]*\bsowuu\s+[^"\n]*)"|'([^'\n]*\bsowuu\s+[^'\n]*)'/g,
        )) {
          const s = g1 ?? g2;
          if (!s) continue;
          for (const [, inner] of s.matchAll(/`([^`]+)`/g)) {
            if (inner) addSnippet(inner, where);
          }
          // Catch unbackticked CLI hints like "Download with sowuu fetch ${dir}" or "run sowuu auto set ${id}"
          for (const [, cmd] of s.matchAll(
            /(?:^|[.:]\s+|\b(?:with|run|try)\s+)(sowuu\s+[a-z][a-z0-9-]*(?:\s+[a-z][a-z0-9-]*)?)/gi,
          )) {
            if (cmd && /^sowuu\s/.test(cmd)) addSnippet(cmd, where);
          }
        }
      }
    }
  }
  return mentions;
}

test("every sowuu command mentioned in messages, skills, and docs is known to the CLI", async () => {
  // Discover command groups dynamically from the real CLI (including aliases like `sub` -> `auto`).
  const topHelp = await ask(dir, ["--help"]);
  expect(topHelp.code).toBe(0);
  const groups = new Set<string>();
  const aliases = new Map<string, string>();
  for (const [, name] of topHelp.out.matchAll(/^  ([a-z][a-z0-9|-]*)/gm)) {
    const parts = name!.split("|");
    const canonical = parts[0]!;
    for (const alias of parts) {
      if (alias !== canonical) aliases.set(alias, canonical);
      if (["help", "dev"].includes(alias)) continue;
      const sub = await ask(dir, [alias, "--help"]);
      if (sub.code === 0 && /^Commands:/m.test(sub.out)) groups.add(alias);
    }
  }
  const subHelp = await ask(dir, ["sub", "--help"]);
  if (subHelp.code === 0 && /^Commands:/m.test(subHelp.out)) {
    groups.add("sub");
    aliases.set("sub", "auto");
  }
  expect(groups.has("auto")).toBe(true);
  expect(groups.has("ext")).toBe(true);

  const mentions = collectMentions();
  expect(mentions.length).toBeGreaterThan(50);

  // Deduplicate by (dev, command words) while keeping example locations for clear failure messages.
  const unique = new Map<string, { dev: boolean; words: string[]; where: string[] }>();
  for (const m of mentions) {
    const [first, second] = m.tokens;
    if (!first) continue;
    // Skip English prose words that follow "sowuu" when it refers to the product/package name.
    if (["commands", "in", "is", "or", "deploy"].includes(first)) continue;
    const words = groups.has(first) && second ? [first, second] : [first];
    const key = `${m.dev ? "dev " : ""}${words.join(" ")}`;
    const entry = unique.get(key) ?? { dev: m.dev, words, where: [] };
    if (entry.where.length < 3 && !entry.where.includes(m.where)) entry.where.push(m.where);
    unique.set(key, entry);
  }

  const unknown: string[] = [];
  for (const [key, { dev, words, where }] of unique) {
    if (dev && OUTSIDE.has(words[0]!)) {
      unknown.push(`sowuu ${key} (forbidden in dev trial) at ${where.join(", ")}`);
      continue;
    }
    const cwd = dev ? trialDir : dir;
    const args = dev ? ["dev", ...words, "--help"] : [...words, "--help"];
    const res = await ask(cwd, args);
    const canonical = [aliases.get(words[0]!) ?? words[0]!, ...words.slice(1)];
    const expected = `Usage: sowuu ${dev ? "dev " : ""}${canonical.join(" ")}`;
    const firstLine = res.out.split("\n", 1)[0] ?? "";
    const ok =
      res.code === 0 &&
      (firstLine === expected ||
        firstLine.startsWith(`${expected} `) ||
        firstLine.startsWith(`${expected}|`));
    if (!ok) {
      unknown.push(`sowuu ${key} at ${where.join(", ")} -> ${res.err.trim() || firstLine}`);
    }
  }
  expect(unknown).toEqual([]);
});
