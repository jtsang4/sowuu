import * as fs from "node:fs";
import { homedir, hostname } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { notSaved, PROBLEMS } from "./messages.ts";
import { isIgnored, nameProblem, randomId } from "./names.ts";

export const policySchema = z.object({
  mirror: z.boolean().optional(),
  exclude: z.array(z.string()).optional(),
  maxFileSize: z.number().int().positive().optional(),
});

const configSchema = z.object({
  root: z.string(),
  device: z.object({ id: z.string(), name: z.string(), slug: z.string() }),
  policy: policySchema.default({}),
  /** Receive only: local changes stay on this device. */
  receiveOnly: z.boolean().default(false),
});
export type Config = z.infer<typeof configSchema>;

export function defaultHome(): string {
  return resolve(process.env.SOWUU_HOME ?? join(homedir(), ".sowuu"));
}

/** Where the context files live unless the user chooses another place. */
export const defaultRoot = (): string => join(homedir(), "sowuu");

/**
 * The AppImage this program runs from. Its content is only there while the process that opened it
 * lives, so whatever must outlive that process has to open the AppImage again.
 */
export function appImage(): string | null {
  const { APPIMAGE, APPDIR } = process.env;
  // A program started by another AppImage inherits its variables.
  return APPIMAGE && APPDIR && process.execPath.startsWith(`${APPDIR}/`) ? APPIMAGE : null;
}

const configFile = (home: string) => join(home, "config.json");

export function readConfig(home: string): Config | null {
  let text: string;
  try {
    text = fs.readFileSync(configFile(home), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    return configSchema.parse(JSON.parse(text));
  } catch (error) {
    throw new Error(`${configFile(home)} is damaged`, { cause: error });
  }
}

export function writeConfig(home: string, config: Config): void {
  writePrivate(configFile(home), `${JSON.stringify(config, null, 2)}\n`);
}

export function createConfig(home: string, options: { root?: string; name?: string } = {}): Config {
  const existing = readConfig(home);
  // A failed first start in an older version left a config but never adopted a directory.
  const database = join(home, "state.db");
  let adopted = false;
  if (fs.existsSync(database)) {
    const db = new DatabaseSync(database, { readOnly: true });
    try {
      adopted = !!db.prepare("SELECT 1 FROM kv WHERE key IN ('root', 'rootId')").get();
    } finally {
      db.close();
    }
  } else if (existing) return existing;
  if (adopted && existing) return existing;
  const name = options.name ?? hostname().replace(/\.(local|lan|home)$/i, "");
  const problem = nameProblem(name.normalize());
  if (problem && options.name) throw new Error(notSaved(problem));
  const config: Config = {
    root: resolve(options.root ?? defaultRoot()),
    device: { id: randomId(20), name, slug: problem ? "device" : name.normalize() },
    policy: {},
    receiveOnly: false,
  };
  prepareRoot(config.root, adopted);
  writeConfig(home, config);
  return config;
}

/** A directory that cannot be used must be known before it is remembered. */
function prepareRoot(root: string, adopted: boolean): void {
  const probe = join(root, `.sowuu-${randomId(6)}.tmp`);
  try {
    fs.mkdirSync(root, { recursive: true });
    if (!adopted && fs.readdirSync(root).some((name) => !isIgnored(name))) {
      throw new Error(PROBLEMS.nonempty);
    }
    fs.writeFileSync(probe, "");
    fs.rmSync(probe);
  } catch (error) {
    const { code = "", message } = error as NodeJS.ErrnoException;
    if (["EACCES", "EPERM", "EROFS"].includes(code)) {
      throw new Error("You have no permission to write to this directory", { cause: error });
    }
    if (["ENOTDIR", "EEXIST"].includes(code)) {
      throw new Error("There is a file where the directory should be", { cause: error });
    }
    throw new Error(message, { cause: error });
  }
}

/** Replaces a file at once and keeps it readable by this user only. */
export function writePrivate(file: string, content: string): void {
  fs.mkdirSync(join(file, ".."), { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomId(6)}`;
  fs.writeFileSync(temp, content, { mode: 0o600 });
  fs.renameSync(temp, file);
}

/**
 * Credentials and space keys, in a file only this user can read.
 *
 * Not in the system keychain: servers have none that is unlocked, and on macOS its access prompts
 * are tied to the exact program, so a background service would stop after each Node.js update.
 */
export class Secrets {
  readonly #file: string;

  constructor(home: string) {
    this.#file = join(home, "secrets.json");
  }

  #all(): Record<string, string> {
    try {
      return JSON.parse(fs.readFileSync(this.#file, "utf8")) as Record<string, string>;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw error;
    }
  }

  get(name: string): string | undefined {
    return this.#all()[name];
  }

  set(name: string, value: string | null): void {
    const all = this.#all();
    if (value === null) delete all[name];
    else all[name] = value;
    writePrivate(this.#file, JSON.stringify(all, null, 2));
  }

  names(prefix: string): string[] {
    return Object.keys(this.#all())
      .filter((name) => name.startsWith(prefix))
      .map((name) => name.slice(prefix.length));
  }
}
