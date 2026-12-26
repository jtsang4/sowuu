import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "electron-vite";
import pkg from "./package.json" with { type: "json" };

/** While developing, the page may talk to Vite. The built one connects to nothing. */
const allowReloading = {
  name: "allow-reloading",
  apply: "serve" as const,
  transformIndexHtml: (html: string) =>
    html.replace("connect-src 'self'", "connect-src 'self' ws:"),
};

export default defineConfig({
  main: {
    define: { __SOWUU_VERSION__: JSON.stringify(pkg.version) },
    build: { externalizeDeps: false, lib: { entry: "src/main/index.ts" } },
  },
  preload: {
    build: {
      externalizeDeps: false,
      lib: { entry: "src/preload/index.ts", formats: ["cjs"] },
      rollupOptions: { output: { entryFileNames: "index.cjs" } },
    },
  },
  renderer: {
    root: "src/renderer",
    build: { minify: true, rollupOptions: { input: "src/renderer/index.html" } },
    plugins: [svelte(), tailwindcss(), allowReloading],
  },
});
