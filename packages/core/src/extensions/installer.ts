import { execFile } from "node:child_process";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { sha256 } from "../blobs.ts";
import { randomId } from "../names.ts";
import type { ExtensionPackage } from "./manifest.ts";
import { readPackage, UnsupportedError } from "./manifest.ts";
import type { Spec } from "./spec.ts";

/** Exactly what was installed, so that another device can install the same. */
export interface Lock {
  version: string;
  /** npm: integrity hash of the package. */
  integrity?: string;
  /** Git: full commit ID. */
  commit?: string;
  /** npm: the lockfile of the package and everything it depends on. */
  lockfile?: string;
}

export interface Staged {
  dir: string;
  packageDir: string;
  package: ExtensionPackage;
  lock: Lock;
}

/**
 * Downloads extensions next to their final place. Nothing here runs their code: npm install scripts
 * are off, and building only reads files.
 */
export class Installer {
  readonly #dir: string;
  readonly #env: NodeJS.ProcessEnv;

  constructor(dir: string, env: NodeJS.ProcessEnv = process.env) {
    this.#dir = dir;
    this.#env = env;
    // Downloads that were interrupted by a restart.
    if (fs.existsSync(dir)) {
      for (const name of fs.readdirSync(dir)) {
        if (name.startsWith("staging-")) this.discard(join(dir, name));
      }
    }
  }

  /** With a lock, installs exactly that version and fails when its content differs. */
  async stage(spec: Exclude<Spec, { type: "file" | "builtin" }>, lock?: Lock): Promise<Staged> {
    const dir = join(this.#dir, `staging-${randomId(8)}`);
    fs.mkdirSync(dir, { recursive: true });
    try {
      return spec.type === "npm"
        ? await this.#stageNpm(spec, dir, lock)
        : await this.#stageGit(spec, dir, lock);
    } catch (error) {
      this.discard(dir);
      throw error;
    }
  }

  /** What cannot be deleted now is deleted at the next start. */
  discard(dir: string): void {
    remove(dir).catch(() => {});
  }

  /** Moves a staged download to its final place and returns the package directory there. */
  activate(staged: Staged): string {
    const { id } = staged.package;
    const { version, integrity, commit } = staged.lock;
    const key = sha256(`${integrity ?? ""}${commit ?? ""}`).slice(0, 8);
    const target = join(this.#dir, id, `${version}-${key}`);
    fs.mkdirSync(dirname(target), { recursive: true });
    if (fs.existsSync(target)) this.discard(staged.dir);
    else fs.renameSync(staged.dir, target);
    return join(target, staged.packageDir.slice(staged.dir.length + 1));
  }

  /** Deletes all versions of an extension except one. */
  clean(id: string, keep: string | null): void {
    const dir = join(this.#dir, id);
    if (!fs.existsSync(dir)) return;
    for (const name of fs.readdirSync(dir)) {
      const version = join(dir, name);
      if (keep?.startsWith(version)) continue;
      // The same version may be installed again before all its files are gone.
      const doomed = join(this.#dir, `staging-${randomId(8)}`);
      try {
        fs.renameSync(version, doomed);
        this.discard(doomed);
      } catch {
        // Windows refuses while something uses the files.
      }
    }
  }

  async #stageNpm(spec: Spec & { type: "npm" }, dir: string, lock?: Lock): Promise<Staged> {
    const { name } = spec;
    const lockfile = join(dir, "package-lock.json");
    if (lock?.lockfile) {
      const dependencies = { [name]: lock.version };
      fs.writeFileSync(join(dir, "package.json"), JSON.stringify({ private: true, dependencies }));
      fs.writeFileSync(lockfile, lock.lockfile);
      await this.#npm(dir, "ci");
    } else {
      fs.writeFileSync(join(dir, "package.json"), JSON.stringify({ private: true }));
      const version = lock?.version ?? spec.range;
      await this.#npm(dir, "install", "--save-exact", `${name}@${version}`);
    }
    const text = fs.readFileSync(lockfile, "utf8");
    const { packages } = JSON.parse(text) as {
      packages: Record<string, { version: string; integrity?: string }>;
    };
    const installed = packages[`node_modules/${name}`];
    if (!installed?.integrity) throw new Error(`The registry gave no integrity hash for ${name}`);
    if (lock?.integrity && lock.integrity !== installed.integrity) {
      throw new Error(
        `${name}@${lock.version} differs from the version installed on another device`,
      );
    }
    const packageDir = join(dir, "node_modules", ...name.split("/"));
    const { version, integrity } = installed;
    return {
      dir,
      packageDir,
      package: readPackage(packageDir),
      lock: { version, integrity, lockfile: text },
    };
  }

  async #stageGit(spec: Spec & { type: "git" }, dir: string, lock?: Lock): Promise<Staged> {
    const repo = join(dir, "repo");
    const git = (...args: string[]) => this.#run("git", args, dir);
    await git("clone", "--quiet", "--no-checkout", "--filter=blob:none", "--", spec.url, repo);
    const commit = lock?.commit ?? (await this.#resolveRef(repo, spec.ref));
    await git("-C", repo, "-c", "advice.detachedHead=false", "checkout", "--quiet", commit, "--");
    const packageDir = join(repo, ...spec.directory.split("/").filter(Boolean));
    const root = fs.realpathSync(repo);
    if (!fs.existsSync(packageDir) || !fs.realpathSync(packageDir).startsWith(root)) {
      throw new Error(`The repository has no directory ${spec.directory}`);
    }
    const found = readPackage(packageDir);
    if (Object.keys(found.dependencies).length > 0) {
      if (!fs.existsSync(join(packageDir, "package-lock.json"))) {
        throw new Error(
          "It has dependencies but no package-lock.json, so its content is not fixed",
        );
      }
      // It could name programs to run and hosts to send credentials to. The user's own one applies.
      await remove(join(packageDir, ".npmrc"));
      await this.#npm(packageDir, "ci");
    }
    await remove(join(repo, ".git"));
    return { dir, packageDir, package: found, lock: { version: found.version, commit } };
  }

  async #resolveRef(repo: string, ref: string): Promise<string> {
    for (const candidate of [`refs/remotes/origin/${ref}`, `refs/tags/${ref}`, ref]) {
      try {
        const args = ["-C", repo, "rev-parse", "--verify", "--quiet", "--end-of-options"];
        return (await this.#run("git", [...args, `${candidate}^{commit}`], repo)).trim();
      } catch {
        // Not this kind of name.
      }
    }
    throw new Error(`The repository has no branch, tag or commit named ${ref}`);
  }

  /** The bundled npm, with the user's own `.npmrc`, so private registries work as in a terminal. */
  #npm(cwd: string, command: string, ...args: string[]): Promise<string> {
    const npm = join(
      dirname(createRequire(import.meta.url).resolve("npm/package.json")),
      "bin/npm-cli.js",
    );
    const flags = [
      "--ignore-scripts",
      "--omit=dev",
      "--legacy-peer-deps",
      "--workspaces=false",
      "--no-audit",
      "--no-fund",
      "--no-update-notifier",
      "--loglevel=error",
    ];
    return this.#run(process.execPath, [npm, command, ...flags, ...args], cwd);
  }

  #run(command: string, args: string[], cwd: string): Promise<string> {
    const env: NodeJS.ProcessEnv = {
      ...this.#env,
      ELECTRON_RUN_AS_NODE: "1",
      GIT_TERMINAL_PROMPT: "0",
      GIT_ALLOW_PROTOCOL: "https:http:ssh:git:file",
      GIT_SSH_COMMAND: this.#env.GIT_SSH_COMMAND ?? "ssh -oBatchMode=yes",
    };
    const options = { cwd, env, timeout: 300_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true };
    return new Promise((resolve, reject) => {
      execFile(command, args, options, (error, stdout, stderr) => {
        if (!error) return resolve(stdout);
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          return reject(new Error(`${command} is not installed`));
        }
        const wanted = /EBADPLATFORM[\s\S]*?wanted (\{.*?\}) \(current/.exec(stderr)?.[1];
        if (wanted) return reject(unsupported(wanted));
        const detail = hideCredentials(stderr.trim().split("\n").slice(0, 6).join("\n"));
        reject(new Error(detail || `${command} failed`));
      });
    });
  }
}

/** Files of Git are read-only. On Windows, `rmSync` of Electron's Node.js does not delete those. */
function remove(dir: string): Promise<void> {
  return fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

function unsupported(wanted: string): Error {
  const { os = [], cpu = [] } = JSON.parse(wanted) as Record<string, string | string[]>;
  return new UnsupportedError({ os: [os].flat(), cpu: [cpu].flat() });
}

/** URLs in error messages may contain tokens. */
function hideCredentials(text: string): string {
  return text.replace(/(https?:\/\/)[^\s/@]+@/g, "$1");
}
