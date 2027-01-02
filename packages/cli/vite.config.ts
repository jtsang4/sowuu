import { readFileSync } from "node:fs";
import { defineConfig } from "vite-plus";

const { version } = JSON.parse(readFileSync(new URL("package.json", import.meta.url), "utf8"));

export default defineConfig({
  pack: {
    entry: { main: "src/main.ts", worker: "../core/src/extensions/worker.ts" },
    copy: [
      { from: "bin", to: "dist" },
      // Extension pages are compiled against it when they are opened.
      { from: "../ui/src", to: "dist", rename: "ui" },
      ...[
        "agent-providers",
        "agent-sessions",
        "kept",
        "personal-sources",
        "questions",
        "routines",
        "todo",
      ].flatMap((name) => [
        { from: `../../extensions/${name}/{package,zh}.json`, to: `dist/extensions/${name}` },
        { from: `../../extensions/${name}/src`, to: `dist/extensions/${name}` },
        { from: `../../extensions/${name}/skill`, to: `dist/extensions/${name}` },
      ]),
      { from: "../../extensions/ntfy/{package,zh}.json", to: "dist/extensions/ntfy" },
      { from: "../../extensions/ntfy/src", to: "dist/extensions/ntfy" },
      { from: "../../extensions/file-text/{package,zh}.json", to: "dist/extensions/file-text" },
      { from: "../../extensions/file-text/src", to: "dist/extensions/file-text" },
    ],
    format: "esm",
    platform: "node",
    target: "node24",
    deps: { neverBundle: ["esbuild", "npm", /^svelte/], alwaysBundle: [/.*/], onlyBundle: false },
    define: { __SOWUU_VERSION__: JSON.stringify(version) },
    outputOptions: { banner: "#!/usr/bin/env node" },
  },
});
