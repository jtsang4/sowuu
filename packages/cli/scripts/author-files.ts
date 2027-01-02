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

fs.mkdirSync(join(target, "docs/extensions"), { recursive: true });
for (const name of ["extensions.md", "design-system.md"]) {
  fs.writeFileSync(join(target, "docs", name), guide(name, "../"));
}
const extensionTopics: Record<string, string> = {
  sources: "Sources, cursors, secrets, per-device data, and notifiers",
  types: "Types, actions, dates, filters, and Overview cards",
  processors: "Processors, extractors, changes API, calling the user's agent, and settings",
  ui: "Pages, viewers, Svelte 5, styling, and translations",
  "skills-and-publish": "Skills, scripts, permissions, CI, publishing, and compatibility",
};
for (const name of Object.keys(extensionTopics)) {
  fs.writeFileSync(
    join(target, "docs/extensions", `${name}.md`),
    guide(`extensions/${name}.md`, "../../"),
  );
}
fs.copyFileSync(join(ui, "src/styles.css"), join(target, "types/ui/styles.css"));

/** Topics of `sowuu skills`: how to work, and the documentation for those who need more. */
const skills = join(target, "../skills");
fs.rmSync(skills, { recursive: true, force: true });
fs.cpSync(join(import.meta.dirname, "../skills"), skills, { recursive: true });
const guides = {
  "extension-guide": ["extensions.md", "Build a source, type, processor, or page (plus topics)"],
  "design-system": ["design-system.md", "Components for pages of extensions"],
  server: ["server.md", "Run a sync server"],
};
for (const [topic, [file, description]] of Object.entries(guides)) {
  const text = guide(file as string, ".sowuu/");
  fs.writeFileSync(join(skills, `${topic}.md`), `---\ndescription: ${description}\n---\n\n${text}`);
}
fs.mkdirSync(join(skills, "extension-guide"), { recursive: true });
for (const [topic, description] of Object.entries(extensionTopics)) {
  const text = guide(`extensions/${topic}.md`, ".sowuu/");
  fs.writeFileSync(
    join(skills, "extension-guide", `${topic}.md`),
    `---\ndescription: ${description}\n---\n\n${text}`,
  );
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
    .replace(/\]\((?:\.\.\/)+(?:extensions|examples)\//g, `](${copy}examples/`)
    .replace(/\]\((?:\.\.\/)+README\.md/g, "](https://github.com/jtsang4/sowuu")
    .replaceAll("`packages/ui/src/styles.css`", "`.sowuu/types/ui/styles.css`");
}
