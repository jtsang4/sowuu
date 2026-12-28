/** Puts everything that authors of extensions need next to the built program, for `sowuu ext new`. */
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const packages = join(import.meta.dirname, "../..");
const target = join(import.meta.dirname, "../dist/author");
fs.rmSync(target, { recursive: true, force: true });
fs.cpSync(join(import.meta.dirname, "../author"), target, { recursive: true });
fs.cpSync(join(packages, "sdk/src"), join(target, "types/sdk"), { recursive: true });

const ui = join(packages, "ui");
const typescript = createRequire(import.meta.url).resolve("typescript/package.json");
const project = join(ui, "tsconfig.svelte.json");
const flags = "--noEmit false --declaration --emitDeclarationOnly --runExternalCode".split(" ");
const directories = ["--rootDir", join(ui, "src"), "--outDir", join(target, "types/ui")];
execFileSync(
  process.execPath,
  [join(dirname(typescript), "bin/tsc"), "-p", project, ...flags, ...directories],
  { cwd: ui, stdio: "inherit" },
);

fs.mkdirSync(join(target, "docs"));
for (const name of ["extensions.md", "design-system.md"]) {
  fs.writeFileSync(join(target, "docs", name), guide(name, "../"));
}
fs.copyFileSync(join(ui, "src/styles.css"), join(target, "types/ui/styles.css"));

/** Topics of `sowuu skills`: how to work, and the documentation for those who need more. */
const skills = join(target, "../skills");
fs.rmSync(skills, { recursive: true, force: true });
fs.cpSync(join(import.meta.dirname, "../skills"), skills, { recursive: true });
const guides = {
  "extension-guide": [
    "extensions.md",
    "Everything about extensions: manifest, sources, actions, pages, publishing",
  ],
  "design-system": ["design-system.md", "Colours, type, and components for pages of extensions"],
  server: ["server.md", "Run a sync server with HTTPS, S3, backups, and updates"],
};
for (const [topic, [file, description]] of Object.entries(guides)) {
  const text = guide(file as string, ".sowuu/");
  fs.writeFileSync(join(skills, `${topic}.md`), `---\ndescription: ${description}\n---\n\n${text}`);
}
fs.cpSync(join(target, "../extensions"), join(target, "examples"), { recursive: true });
fs.cpSync(join(packages, "../examples"), join(target, "examples"), {
  recursive: true,
  filter: (file) => !file.includes("node_modules"),
});

/** Documentation whose links also work in the directory of an extension. `copy` leads to `.sowuu`. */
function guide(name: string, copy: string): string {
  return fs
    .readFileSync(join(packages, "../docs", name), "utf8")
    .replace(/\]\(\.\.\/(?:extensions|examples)\//g, `](${copy}examples/`)
    .replaceAll("](../README.md", "](https://github.com/jtsang4/sowuu")
    .replaceAll("`packages/ui/src/styles.css`", "`.sowuu/types/ui/styles.css`");
}
