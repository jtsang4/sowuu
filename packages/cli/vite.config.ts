import { readFileSync } from "node:fs";
import { defineConfig } from "vite-plus";

const { version } = JSON.parse(readFileSync(new URL("package.json", import.meta.url), "utf8"));

export default defineConfig({
  pack: {
    entry: { main: "src/main.ts", worker: "../core/src/extensions/worker.ts" },
    copy: ["agent-sessions", "todo"].flatMap((name) => [
      { from: `../../extensions/${name}/package.json`, to: `dist/extensions/${name}` },
      { from: `../../extensions/${name}/src`, to: `dist/extensions/${name}` },
    ]),
    format: "esm",
    platform: "node",
    target: "node24",
    deps: { neverBundle: ["esbuild", "npm"], alwaysBundle: [/.*/], onlyBundle: false },
    define: { __SOWUU_VERSION__: JSON.stringify(version) },
    outputOptions: { banner: "#!/usr/bin/env node" },
  },
});
