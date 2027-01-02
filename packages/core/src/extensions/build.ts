import * as fs from "node:fs";
import { isBuiltin } from "node:module";
import { basename, dirname, join } from "node:path";
import { linkKey, localIso, shortPath, sowuuCommand, windowsShell } from "@sowuu/sdk";
import { build, stop, transform } from "esbuild";
import type { BuildOptions, BuildResult, Plugin } from "esbuild";

const COMPILER_IDLE = 15_000;
let compilerIdle: number | null = COMPILER_IDLE;
let activeBuilds = 0;
let idleTimer: NodeJS.Timeout | undefined;
let stopping: Promise<void> | undefined;

/** For tests: milliseconds without a build before esbuild exits, or null for never. */
export function setCompilerIdle(ms: number | null): void {
  compilerIdle = ms;
  clearTimeout(idleTimer);
  idleTimer = undefined;
}

function scheduleStop(): void {
  if (compilerIdle === null || activeBuilds > 0) return;
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    idleTimer = undefined;
    if (activeBuilds === 0) void stopCompiler();
  }, compilerIdle).unref();
}

async function withCompiler<T>(work: () => Promise<T>): Promise<T> {
  clearTimeout(idleTimer);
  idleTimer = undefined;
  if (stopping) await stopping;
  activeBuilds++;
  try {
    return await work();
  } finally {
    if (--activeBuilds === 0) scheduleStop();
  }
}

/** Ends the background esbuild service so a daemon leaves no child process behind on exit or at rest. */
export function stopCompiler(): Promise<void> {
  clearTimeout(idleTimer);
  idleTimer = undefined;
  if (stopping) return stopping;
  const done = stop().finally(() => {
    if (stopping === done) stopping = undefined;
  });
  stopping = done;
  return done;
}

const SDK: Record<string, string> = {
  "@sowuu/sdk": `export const defineCollector = (setup) => setup;
export const defineTypes = (setup) => setup;
export const sowuuCommand = ${sowuuCommand.toString()};
export const windowsShell = ${windowsShell.toString()};
export const linkKey = ${linkKey.toString()};
export const localIso = ${localIso.toString()};
export const shortPath = ${shortPath.toString()};
export class SourceError extends Error {
  name = "SourceError";
  constructor(message, hint) { super(message); this.hint = hint; }
}
export class Unavailable extends Error {
  name = "Unavailable";
  constructor(message, hint, offer) { super(message); this.hint = hint; this.offer = offer; }
}`,
  "@sowuu/sdk/ui": "export const defineUi = (setup) => setup;",
  "@sowuu/sdk/script": "export const defineScript = (script) => script;",
};

/** The SDK comes from the host, so an extension needs it only for types. */
const sdk: Plugin = {
  name: "sowuu-sdk",
  setup(b) {
    b.onResolve({ filter: /^@sowuu\/sdk(\/(ui|script))?$/ }, ({ path }) => ({
      path,
      namespace: "sdk",
    }));
    b.onLoad({ filter: /.*/, namespace: "sdk" }, ({ path }) => ({ contents: SDK[path] as string }));
  },
};

const HERE = import.meta.dirname;
/** Source of `@sowuu/ui`: a copy next to the built program, or the package in this repository. */
const UI_LIBRARY =
  [join(HERE, "ui"), join(HERE, "../../../ui/src")].find((dir) => fs.existsSync(dir)) ?? "";

/**
 * Compiles Svelte with the host's compiler. Components, runtime and `@sowuu/ui` are the host's too,
 * so an extension always fits the version of the app it runs in.
 */
const svelte: Plugin = {
  name: "sowuu-svelte",
  setup(b) {
    b.onResolve({ filter: /^@sowuu\/ui$/ }, () => ({ path: join(UI_LIBRARY, "index.ts") }));
    b.onResolve({ filter: /^(svelte|marked)(\/|$)/ }, ({ path, kind, pluginData }) =>
      pluginData === "host"
        ? undefined
        : b.resolve(path, {
            kind,
            resolveDir: path.startsWith("marked") ? UI_LIBRARY : HERE,
            pluginData: "host",
          }),
    );
    b.onLoad({ filter: /\.svelte$/ }, async ({ path }) => {
      const { compile } = await import("svelte/compiler");
      const source = fs.readFileSync(path, "utf8");
      return compiled(path, () =>
        compile(source, {
          filename: path,
          name: basename(path, ".svelte").replace(/\W/g, "_"),
          generate: "client",
          css: "injected",
          runes: path.includes("node_modules") ? undefined : true,
        }),
      );
    });
    b.onLoad({ filter: /\.svelte\.[jt]s$/ }, async ({ path }) => {
      const { compileModule } = await import("svelte/compiler");
      const source = fs.readFileSync(path, "utf8");
      const { code } = await withCompiler(() =>
        transform(source, {
          loader: path.endsWith("ts") ? "ts" : "js",
          target: "esnext",
        }),
      );
      return compiled(path, () => compileModule(code, { filename: path, generate: "client" }));
    });
  },
};

function compiled(file: string, run: () => { js: { code: string } }) {
  try {
    return { contents: run().js.code, loader: "js" as const };
  } catch (error) {
    const { message, start } = error as Error & { start?: { line: number; column: number } };
    const location = start ? { file, line: start.line, column: start.column } : { file };
    return { errors: [{ text: message.split("\n")[0] as string, location }] };
  }
}

/** The two parts of an extension that run in its process. */
export type Part = "collector" | "types";

const noDevice: Plugin = {
  name: "sowuu-no-device",
  setup(b) {
    b.onResolve({ filter: /.*/ }, ({ path }) =>
      isBuiltin(path)
        ? {
            errors: [
              {
                text: `"${path}" is not possible here, because types run on every device. Move what needs it into the collector`,
              },
            ],
          }
        : undefined,
    );
  },
};

/**
 * Compiles an extension's TypeScript, so authors need not commit build output. A script is like the
 * collector: both can use everything that a device has.
 */
export async function buildPart(
  packageDir: string,
  part: Part | "script",
  entry: string,
  outfile: string,
  /** Without it, the result is not the file but an address with the same code in it. */
  write = true,
): Promise<string> {
  if (write) fs.mkdirSync(dirname(outfile), { recursive: true });
  const { outputFiles } = await run({
    // Paths in the compiled script, and thus its version, must agree across working directories.
    absWorkingDir: part === "script" ? packageDir : undefined,
    entryPoints: [join(packageDir, entry)],
    // The source map has relative paths, which a link in between would make wrong.
    outfile: join(fs.realpathSync(dirname(outfile)), basename(outfile)),
    write,
    target: "node24",
    sourcemap: "inline",
    ...(part === "types"
      ? { platform: "browser", plugins: [sdk, noDevice] }
      : {
          platform: "node",
          plugins: [sdk],
          // CommonJS dependencies call `require` for Node's own modules.
          banner: {
            js: 'import { createRequire as __cr } from "node:module"; const require = __cr(process.execPath);',
          },
        }),
  });
  if (write) return outfile;
  return `data:text/javascript;base64,${Buffer.from(outputFiles![0]!.contents).toString("base64")}`;
}

export async function buildUi(packageDir: string, entry: string): Promise<string> {
  const { outputFiles } = await run({
    entryPoints: [join(packageDir, entry)],
    write: false,
    platform: "browser",
    target: "chrome150",
    conditions: ["svelte", "browser", "production"],
    jsx: "automatic",
    minify: true,
    plugins: [sdk, svelte],
  });
  return outputFiles?.[0]?.text ?? "";
}

async function run(options: BuildOptions): Promise<BuildResult> {
  try {
    return await withCompiler(() =>
      build({ bundle: true, format: "esm", logLevel: "silent", ...options }),
    );
  } catch (error) {
    const { errors } = error as {
      errors?: { text: string; location?: { file: string; line: number } }[];
    };
    if (!errors?.length) throw error;
    const lines = errors.slice(0, 10).map(({ text, location }) => {
      return location ? `${location.file}:${location.line}: ${text}` : text;
    });
    if (errors.length > lines.length) lines.push(`and ${errors.length - lines.length} more`);
    throw new Error(`The extension does not compile. ${lines.join("\n")}`, { cause: error });
  }
}
