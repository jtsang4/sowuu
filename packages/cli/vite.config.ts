import { readFileSync } from "node:fs";
import { defineConfig } from "vite-plus";

const { version } = JSON.parse(readFileSync(new URL("package.json", import.meta.url), "utf8"));

export default defineConfig({
  pack: {
    entry: ["src/main.ts"],
    format: "esm",
    platform: "node",
    target: "node24",
    deps: { neverBundle: ["esbuild", "npm"], alwaysBundle: [/.*/], onlyBundle: false },
    define: { __SOWUU_VERSION__: JSON.stringify(version) },
    outputOptions: { banner: "#!/usr/bin/env node" },
  },
});
