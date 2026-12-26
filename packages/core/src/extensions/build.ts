import { join } from "node:path";
import { build } from "esbuild";
import type { Plugin } from "esbuild";

/** Libraries the desktop app shares with extension pages. Two copies of React cannot work together. */
const SHARED = ["react", "react/jsx-runtime", "react-dom"];

const SDK: Record<string, string> = {
  "@sowuu/sdk": "export const defineBackend = (setup) => setup;",
  "@sowuu/sdk/ui": "export const defineUi = (setup) => setup;",
};

/** The SDK comes from the host, so an extension needs it only for types. */
const sdk: Plugin = {
  name: "sowuu-sdk",
  setup(b) {
    b.onResolve({ filter: /^@sowuu\/sdk(\/ui)?$/ }, ({ path }) => ({ path, namespace: "sdk" }));
    b.onLoad({ filter: /.*/, namespace: "sdk" }, ({ path }) => ({ contents: SDK[path] as string }));
  },
};

const shared: Plugin = {
  name: "sowuu-shared",
  setup(b) {
    b.onResolve({ filter: /^react(-dom|\/jsx-runtime)?$/ }, ({ path }) => ({
      path,
      namespace: "shared",
    }));
    b.onLoad({ filter: /.*/, namespace: "shared" }, ({ path }) => ({
      contents: `module.exports = globalThis.__sowuuShared[${JSON.stringify(path)}];`,
    }));
  },
};

/** Compiles an extension's TypeScript, so authors need not commit build output. */
export async function buildBackend(packageDir: string, entry: string, outfile: string) {
  await run({
    entryPoints: [join(packageDir, entry)],
    outfile,
    platform: "node",
    target: "node24",
    plugins: [sdk],
    // CommonJS dependencies call `require` for Node's own modules.
    banner: {
      js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);',
    },
  });
}

export async function buildUi(packageDir: string, entry: string): Promise<string> {
  const { outputFiles } = await run({
    entryPoints: [join(packageDir, entry)],
    write: false,
    platform: "browser",
    target: "chrome150",
    jsx: "automatic",
    plugins: [sdk, shared],
  });
  return outputFiles?.[0]?.text ?? "";
}

export const SHARED_UI_MODULES: readonly string[] = SHARED;

async function run(options: Parameters<typeof build>[0]) {
  try {
    return await build({
      bundle: true,
      format: "esm",
      logLevel: "silent",
      sourcemap: "inline",
      ...options,
    });
  } catch (error) {
    const { errors } = error as {
      errors?: { text: string; location?: { file: string; line: number } }[];
    };
    const [first] = errors ?? [];
    if (!first) throw error;
    const at = first.location ? `${first.location.file}:${first.location.line}: ` : "";
    throw new Error(`The extension does not compile. ${at}${first.text}`, { cause: error });
  }
}
