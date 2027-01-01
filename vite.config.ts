import { defineConfig } from "vite-plus";

export default defineConfig({
  test: {
    include: ["{packages,extensions,apps}/**/test/**/*.test.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
  fmt: { printWidth: 100, ignorePatterns: ["pnpm-lock.yaml", "scenarios/people"] },
  lint: { ignorePatterns: ["dist", "out", "packages/cli/author"], options: { typeAware: true } },
});
