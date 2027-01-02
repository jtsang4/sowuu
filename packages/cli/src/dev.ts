import { execFile, spawn } from "node:child_process";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { basename, dirname, join, posix, relative, resolve, sep } from "node:path";
import { appImage, createConfig, defaultHome } from "@sowuu/core/config";
import { RELEASES, VERSION } from "@sowuu/core/version";
import { sha256 } from "@sowuu/core/blobs";
import { optionsOf } from "@sowuu/core/extensions/check";
import type { CheckReport } from "@sowuu/core/extensions/check";
import { createClient } from "@sowuu/core/ipc";
import type { ExtensionInfo } from "@sowuu/core/extensions/manager";
import { filesOfSkill } from "@sowuu/core/extensions/skills";
import type { Client } from "@sowuu/core/ipc";
import type { Fields } from "@sowuu/sdk";
import { isWithin, slug } from "@sowuu/core/names";
import { plural } from "./changes.ts";
import { isRunning, logFile, startDaemon, stopDaemon } from "./launch.ts";
import { valueAt } from "./places.ts";
import { loadScript } from "./script.ts";
import { hasProgram } from "./tools.ts";

/**
 * `sowuu dev <command>`: any command of this program, in a Sowuu that only the extension in the present
 * directory lives in. Authors and their agents can try everything there without touching the context
 * of the user.
 */
export interface Trial {
  /** Directory of the extension. */
  dir: string;
  home: string;
  root: string;
}

/** Guide, types and template. `scripts/author-files.ts` puts them next to the program. */
const AUTHOR_FILES = join(
  import.meta.dirname,
  import.meta.url.endsWith(".ts") ? "../dist/author" : "author",
);
/** Inside the extension's directory, written again after an update, and ignored by Git. */
const COPY = ".sowuu";
const NOT_SOURCE = new Set(["node_modules", ".git", COPY]);

/** The trial space is one device without a server, and nothing may lead from it to the real context. */
export const OUTSIDE = new Set(
  "init agents server service update connect join invite devices recovery-code sync disconnect".split(
    " ",
  ),
);

/** The trial space of the extension that contains a directory. */
export function findTrial(from: string): Trial | null {
  for (let dir = fs.realpathSync(from); ; dir = dirname(dir)) {
    if (isExtension(dir)) {
      const name = `${slug(basename(dir), "extension")}-${sha256(dir).slice(0, 8)}`;
      const space = join(defaultHome(), "dev", name);
      return { dir, home: join(space, "home"), root: join(space, "context") };
    }
    if (dirname(dir) === dir) return null;
  }
}

function isExtension(dir: string): boolean {
  const file = join(dir, "package.json");
  if (!fs.existsSync(file)) return false;
  try {
    return "sowuu" in (JSON.parse(fs.readFileSync(file, "utf8")) as object);
  } catch (error) {
    throw new Error(`${file} is not valid JSON: ${(error as Error).message}`, { cause: error });
  }
}

// A new extension

export function createExtension(directory: string, title?: string): string {
  const dir = resolve(directory);
  if (fs.existsSync(dir) && fs.readdirSync(dir).some((name) => name !== ".git")) {
    throw new Error(`${dir} is not empty`);
  }
  const id = slug(basename(dir), "extension");
  const words = id.replace(/^sowuu-/, "").replaceAll("-", " ");
  const values: Record<string, string> = {
    id,
    name: id,
    title: title ?? words.charAt(0).toUpperCase() + words.slice(1),
    directory: dir,
  };
  const template = join(AUTHOR_FILES, "template");
  for (const path of sourceFiles(template)) {
    const file = relative(template, path);
    const text = fs.readFileSync(path, "utf8");
    const filled = text.replace(/\{\{(\w+)\}\}/g, (_, key: string) =>
      file.endsWith(".json") || file.endsWith(".ts")
        ? JSON.stringify(values[key]).slice(1, -1)
        : (values[key] as string),
    );
    // npm leaves out files with the name .gitignore.
    const target = join(dir, file === "gitignore" ? ".gitignore" : file);
    fs.mkdirSync(dirname(target), { recursive: true });
    fs.writeFileSync(target, filled);
  }
  writeCopy(dir);
  return dir;
}

function writeCopy(dir: string): void {
  const target = join(dir, COPY);
  const stamp = join(target, "version");
  const present = fs.existsSync(stamp) ? fs.readFileSync(stamp, "utf8") : "";
  if (present === VERSION && VERSION !== "0.0.0") return;
  fs.rmSync(target, { recursive: true, force: true });
  fs.cpSync(AUTHOR_FILES, target, {
    recursive: true,
    filter: (path) => path !== join(AUTHOR_FILES, "template"),
  });
  fs.writeFileSync(join(target, ".gitignore"), "*\n");
  fs.writeFileSync(stamp, VERSION);
}

// The trial space

interface State {
  /** Of the source that runs now. */
  source?: string;
  /** How much of the log the author has seen. */
  seen?: number;
  /** The source that the last picture shows. */
  pictured?: string;
  /** Scripts that ran without an error, and the source that they belong to. */
  scripts?: { source?: string; files: string[] };
  /** Files of pictures, which can be in the directory of the extension without belonging to it. */
  pictures?: string[];
}
const stateFile = ({ home }: Trial) => join(home, "trial.json");

function readState(trial: Trial): State {
  try {
    return JSON.parse(fs.readFileSync(stateFile(trial), "utf8")) as State;
  } catch {
    return {};
  }
}

function saveState(trial: Trial, change: State): void {
  fs.writeFileSync(stateFile(trial), JSON.stringify({ ...readState(trial), ...change }));
}

/** Remembers that the author has tried a script since the last change. */
export function noteScript(trial: Trial, file: string): void {
  const { source, scripts } = readState(trial);
  const files = scripts?.source === source ? (scripts?.files ?? []) : [];
  saveState(trial, { scripts: { source, files: [...files, fs.realpathSync.native(file)] } });
}

function* sourceFiles(dir: string): Generator<string> {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (NOT_SOURCE.has(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* sourceFiles(path);
    else if (entry.isFile()) yield path;
  }
}

/** Changes with every file of the extension, and when a package manager has run. */
function fingerprint(trial: Trial): string {
  const { pictures = [] } = readState(trial);
  const packages = join(trial.dir, "node_modules");
  const files = [...sourceFiles(trial.dir)].filter((file) => !pictures.includes(file));
  if (fs.existsSync(packages)) files.push(packages);
  const parts = files.map((file) => {
    const { mtimeMs, size } = fs.statSync(file);
    return `${file}|${mtimeMs}|${size}`;
  });
  return sha256(parts.sort().join("\n"));
}

/** Starts the trial space with the present code of the extension. Returns its ID. */
export async function prepare(trial: Trial): Promise<{ id: string; error: string | null }> {
  const { dir, home, root } = trial;
  writeCopy(dir);
  createConfig(home, { root, name: "Trial" });
  // Inherited by the background process and by the extension's own.
  process.env.SOWUU_DEV = "1";
  const client = createClient(home);
  if ((await isRunning(home)) && (await client.status()).version !== VERSION) {
    await stopDaemon(home);
  }
  const source = fingerprint(trial);
  let isCurrent = readState(trial).source === source;
  if (!(await isRunning(home))) {
    await startDaemon(home);
    // Waits until extensions have started. That compiles what is there now.
    await client.types({ complete: true });
    isCurrent = true;
  }
  const plan = await client.inspectExtension({ source: dir });
  const local = (await client.listExtensions({ complete: true })).filter(
    (e) => e.source === plan.source,
  );
  // The author gave it another name.
  for (const old of local) if (old.id !== plan.id) await client.removeExtension({ id: old.id });
  const present = local.find((e) => e.id === plan.id);
  let info: Pick<ExtensionInfo, "state" | "error"> | undefined = present;
  if (!present) info = await client.installExtension({ token: plan.token });
  else {
    await client.cancelExtension({ token: plan.token });
    if (!isCurrent) info = await client.reloadExtension({ id: plan.id });
  }
  saveState(trial, { source });
  return { id: plan.id, error: info?.state === "failed" ? info.error : null };
}

/** What the extension has logged since the author last looked. */
export async function newLog(trial: Trial): Promise<string> {
  const file = logFile(trial.home);
  if (!fs.existsSync(file) || !fs.existsSync(stateFile(trial))) return "";
  // Its output takes another way than the answer to a command.
  await new Promise((done) => setTimeout(done, 100));
  const log = fs.readFileSync(file);
  const { seen = 0 } = readState(trial);
  saveState(trial, { seen: log.length });
  const lines = log
    .subarray(seen > log.length ? 0 : seen)
    .toString("utf8")
    .split("\n")
    .filter((line) => line.trim() && !line.includes(" Sowuu is running for "))
    .map((line) => line.replace(/^\d{4}-\S+Z /, ""));
  const last = lines.slice(-200);
  if (lines.length > last.length)
    last.unshift(`… ${plural(lines.length - last.length, "more line")} in ${file}`);
  return last.join("\n");
}

/** Credentials stay, because only the user can enter them again. */
export async function reset({ home, root }: Trial): Promise<void> {
  await stopDaemon(home);
  const keep = new Set(["secrets.json", "config.json"]);
  for (const name of fs.existsSync(home) ? fs.readdirSync(home) : []) {
    if (keep.has(name)) continue;
    fs.rmSync(join(home, name), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  fs.mkdirSync(root, { recursive: true });
}

// Checking

export async function checkAll(trial: Trial, client: Client, id: string): Promise<CheckReport> {
  const [report, types, all] = await Promise.all([
    client.checkExtension({ id }),
    checkTypes(trial.dir),
    client.listExtensions({ complete: true }),
  ]);
  const skill = await checkSkill(trial, client, new Set(all.map((e) => e.id)));
  const { source, pictured } = readState(trial);
  // Only the app can run them, and only a look at them shows whether they are right.
  const isUnseen = all.find((e) => e.id === id)?.hasUi && pictured !== source;
  const hasApp = resolveApp() !== undefined;
  const untried = [
    ...report.untried,
    ...(skill.untried ?? []),
    ...(isUnseen && hasApp ? ["shot <page or path> page.png  (needs the desktop app)"] : []),
  ];
  const appWarning =
    isUnseen && !hasApp
      ? [
          "Pages were not pictured because the desktop app is not installed here (`sowuu dev shot <page or path> page.png` needs the desktop app, or SOWUU_APP)",
        ]
      : [];
  return {
    ...report,
    passed: [...report.passed, ...(types.passed ?? []), ...(skill.passed ?? [])],
    errors: [...report.errors, ...(types.errors ?? []), ...(skill.errors ?? [])],
    warnings: [
      ...report.warnings,
      ...(types.warnings ?? []),
      ...(skill.warnings ?? []),
      ...appWarning,
    ],
    untried: untried.map((command) => `sowuu dev ${command}`),
  };
}

/** How a SKILL.md mentions a script: `sowuu run <directory of this skill>/scripts/a.ts --name value`. */
const MENTION = /sowuu (?:dev )?run (?:<[^>]*>\/)?(\S+\.[cm]?[jt]s)\b([^\n`|&;]*)/g;
const LINK = /\]\((?!\w+:|[/#])([^)#\s]+)/g;
const CONDITION_MARK = /<!-- (end)?if:([\w-]+) -->/g;

function decoded(link: string): string {
  try {
    return decodeURIComponent(link);
  } catch {
    return link;
  }
}

/** Whether the scripts say what they do, and whether the instructions fit them. */
async function checkSkill(
  trial: Trial,
  client: Client,
  knownExtensions: ReadonlySet<string>,
): Promise<Partial<CheckReport>> {
  const manifest = fs.readFileSync(join(trial.dir, "package.json"), "utf8");
  const { skill } = (JSON.parse(manifest) as { sowuu: { skill?: string } }).sowuu;
  const dir = skill && join(trial.dir, skill);
  // A missing one is an error of the extension already.
  if (!dir || !fs.existsSync(dir)) return {};
  const passed: string[] = [];
  const errors: string[] = [];
  const warnings: string[] = [];
  const untried: string[] = [];
  const files = filesOfSkill(dir);
  const { source, scripts } = readState(trial);
  const tried = scripts?.source === source ? (scripts?.files ?? []) : [];
  const inputs = new Map<string, Fields>();
  for (const file of files) {
    const path = join(dir, file);
    if (!/\.[cm]?[jt]s$/.test(file)) continue;
    if (!fs.readFileSync(path, "utf8").includes("@sowuu/sdk/script")) continue;
    const name = relative(trial.dir, path).split(sep).join("/");
    try {
      const { definition } = await loadScript(client, path);
      inputs.set(file, definition.input ?? {});
      if (tried.includes(fs.realpathSync.native(path))) passed.push(`Script ${name} ran`);
      else untried.push(`run ${name}${optionsOf(definition.input ?? {})}`);
    } catch (error) {
      errors.push(`Script ${name}: ${(error as Error).message}`);
      inputs.set(file, {});
    }
  }
  const before = errors.length;
  for (const file of files.filter((name) => name.endsWith(".md"))) {
    const text = fs.readFileSync(join(dir, file), "utf8").replace(/\\\r?\n\s*/g, " ");
    for (const [, target] of text.matchAll(LINK)) {
      // Hidden files, links, and whatever is outside of the skill do not reach the copy.
      const linked = posix.join(dirname(file), decoded(target as string)).replace(/\/$/, "");
      if (linked !== "." && !files.some((known) => isWithin(known, linked)))
        errors.push(`${file} links to ${target}, which is not in the skill`);
    }
    for (const [, target, rest] of text.matchAll(MENTION)) {
      const known = [...inputs.keys()].find((script) => `/${target}`.endsWith(`/${script}`));
      if (!known) {
        errors.push(`${file} mentions the script ${target}, which does not exist`);
        continue;
      }
      const fields = inputs.get(known) as Fields;
      for (const [, name] of (rest as string).replace(/ #.*$/, "").matchAll(/ --([\w-]+)/g)) {
        if (name === "help" || Object.hasOwn(fields, (name as string).replace(/^no-/, "")))
          continue;
        if (Object.hasOwn(fields, name as string)) continue;
        errors.push(`${file} uses --${name}, which ${known} does not have`);
      }
    }
    let open: string | null = null;
    for (const [, isEnd, target] of text.matchAll(CONDITION_MARK)) {
      if (!isEnd) {
        if (open) errors.push(`${file} has an unclosed <!-- if:${open} --> marker`);
        open = target!;
        if (!knownExtensions.has(open))
          warnings.push(`${file} checks <!-- if:${open} -->, which is not installed here`);
      } else if (open === target) {
        open = null;
      } else {
        errors.push(`${file} has an unexpected <!-- endif:${target} --> marker`);
      }
    }
    if (open) errors.push(`${file} has an unclosed <!-- if:${open} --> marker`);
  }
  if (errors.length === before) passed.push("The skill fits its scripts");
  return { passed, errors, warnings, untried };
}

/** With the compiler that the extension brings, because Sowuu itself needs none. */
async function checkTypes(dir: string): Promise<Partial<CheckReport>> {
  if (!fs.existsSync(join(dir, "tsconfig.json"))) {
    const content =
      '{ "extends": "./.sowuu/tsconfig.json", "include": ["**/*.ts", "**/*.svelte"] }';
    return { warnings: [`Types were not checked. Create tsconfig.json with ${content}`] };
  }
  const usesSvelte = [...sourceFiles(dir)].some((file) => file.endsWith(".svelte"));
  const [tool, command, args] = usesSvelte
    ? ([
        "svelte-check",
        "svelte-check",
        ["--tsconfig", `./${COPY}/tsconfig.svelte.json`, "--output", "human"],
      ] as const)
    : (["typescript", "tsc", ["-p", ".", "--noEmit", "--pretty", "false"]] as const);
  const program = findProgram(dir, tool, command);
  if (!program) {
    const svelte = usesSvelte ? " svelte svelte-check @sveltejs/ts-content-mapper" : "";
    const packages = `typescript @types/node${svelte}`;
    const manifest = fs.readFileSync(join(dir, "package.json"), "utf8");
    const { devDependencies = {} } = JSON.parse(manifest) as {
      devDependencies?: Record<string, string>;
    };
    const isListed = packages.split(" ").every((name) => name in devDependencies);
    const install = isListed ? "npm install" : `npm install --save-dev ${packages}`;
    const hasPkgManager = ["npm", "pnpm", "bun"].some(hasProgram);
    return {
      warnings: [
        hasPkgManager
          ? `Types were not checked (optional). Run \`${install}\` in ${dir} for type checking.`
          : `Types were not checked (optional; needs Node.js and \`${install}\` in ${dir}).`,
      ],
    };
  }
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };
  return new Promise((done) => {
    execFile(process.execPath, [program, ...args], { cwd: dir, env }, (error, stdout, stderr) => {
      if (!error) return done({ passed: ["The types are correct"] });
      const lines = (stdout.trim() || stderr.trim() || error.message).split("\n");
      const more = lines.length > 30 ? [`… and ${plural(lines.length - 30, "more line")}`] : [];
      done({ errors: [`The types are wrong:\n${[...lines.slice(0, 30), ...more].join("\n")}`] });
    });
  });
}

function findProgram(dir: string, name: string, command: string): string | null {
  try {
    const file = createRequire(join(dir, "package.json")).resolve(`${name}/package.json`);
    const { bin } = JSON.parse(fs.readFileSync(file, "utf8")) as {
      bin: string | Record<string, string>;
    };
    return join(dirname(file), typeof bin === "string" ? bin : (bin[command] as string));
  } catch {
    return null;
  }
}

export function describeReport({ id, passed, errors, warnings, untried }: CheckReport): string {
  const indent = (text: string) => text.replaceAll("\n", "\n         ");
  const lines = [
    ...passed.map((text) => `ok       ${indent(text)}`),
    ...warnings.map((text) => `warning  ${indent(text)}`),
    ...errors.map((text) => `error    ${indent(text)}`),
    ...untried.map((text) => `untried  ${text}`),
  ];
  if (errors.length > 0) lines.push(`\n${id} has errors.`);
  else if (untried.length > 0)
    lines.push(`\nRun the untried commands with real values, then check again.`);
  else lines.push(`\n${id} works.`);
  return lines.join("\n");
}

// The desktop app

/** `SOWUU_APP` names a program elsewhere. `SOWUU_APP_DIR` is for an app that is not packaged. */
function resolveApp(): string | undefined {
  const { SOWUU_APP, LOCALAPPDATA = "" } = process.env;
  const own = process.versions.electron ? (appImage() ?? process.execPath) : undefined;
  const places = [
    SOWUU_APP ?? own ?? "",
    "/Applications/Sowuu.app/Contents/MacOS/Sowuu",
    join(homedir(), "Applications/Sowuu.app/Contents/MacOS/Sowuu"),
    // The installer names the directory after the package of the app.
    join(LOCALAPPDATA, "Programs/@sowuudesktop/Sowuu.exe"),
    "/opt/Sowuu/sowuu-desktop",
  ];
  return places.find((path) => path && fs.existsSync(path));
}

function findApp(): string {
  const found = resolveApp();
  if (found) return found;
  throw new Error(
    `This needs the desktop app: ${RELEASES}\n` +
      "If it is installed in another place, set SOWUU_APP to its program.",
  );
}

export interface Picture {
  target: string;
  file: string;
  width: number;
  height: number;
  dark: boolean;
  language: string;
}

function appCommand({ home }: Trial, extra: Record<string, string>, flags: string[]) {
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  const { SOWUU_APP_DIR } = env;
  const data = join(dirname(home), "app");
  return {
    command: findApp(),
    args: [...(SOWUU_APP_DIR ? [SOWUU_APP_DIR] : []), `--user-data-dir=${data}`, ...flags],
    env: { ...env, ...extra, SOWUU_HOME: home, SOWUU_DEV: "1" },
  };
}

/** A page is written as in the app: `<extension>/<page>`. The author need not repeat the first part. */
const full = (target: string, id: string, { root }: Trial) => {
  const uri = valueAt(root, target);
  return uri.startsWith("sowuu://") || uri.startsWith(`${id}/`) ? uri : `${id}/${uri}`;
};

/** Opens the app without a window, saves a picture, and returns the text that is visible. */
export async function takePicture(trial: Trial, id: string, picture: Picture): Promise<string> {
  const request = {
    ...picture,
    target: full(picture.target, id, trial),
    file: resolve(picture.file),
  };
  fs.mkdirSync(dirname(request.file), { recursive: true });
  fs.rmSync(request.file, { force: true });
  const { source, pictures = [] } = readState(trial);
  const actual = join(fs.realpathSync(dirname(request.file)), basename(request.file));
  saveState(trial, { pictures: [...new Set([...pictures, actual])] });
  const { command, args, env } = appCommand(trial, { SOWUU_SHOT: JSON.stringify(request) }, [
    `--lang=${picture.language}`,
  ]);
  return new Promise((done, reject) => {
    const options = { env, timeout: 60_000, maxBuffer: 16 * 1024 * 1024 };
    execFile(command, args, options, (error, stdout, stderr) => {
      const mark = "SOWUU-SHOT ";
      const answer = stdout.split("\n").find((line) => line.startsWith(mark));
      if (!answer) {
        const reason = error?.killed ? "It did not answer. Is the app up to date?" : stderr.trim();
        return reject(new Error(`The app took no picture. ${reason}`));
      }
      const result = JSON.parse(answer.slice(mark.length)) as { text: string; errors: string[] };
      if (result.errors.length > 0) reject(new Error(result.errors.join("\n")));
      else {
        saveState(trial, { pictured: source });
        done(result.text);
      }
    });
  });
}

/** Opens the app for the user, or for a program that drives it through the debugging port. */
export function openApp(trial: Trial, id: string, target?: string, port?: string): void {
  const show: Record<string, string> = target ? { SOWUU_SHOW: full(target, id, trial) } : {};
  const { command, args, env } = appCommand(
    trial,
    show,
    port ? [`--remote-debugging-port=${port}`] : [],
  );
  spawn(command, args, { env, detached: true, stdio: "ignore" }).unref();
}
