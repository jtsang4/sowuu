import { defineConfig } from "vite-plus";

export default defineConfig({
  test: {
    include: ["{packages,extensions,apps,scenarios}/**/test/**/*.test.ts"],
    // A test that runs thirty commands takes a minute on the Intel Macs of the CI, without waiting for anything.
    testTimeout: process.env.CI ? 120_000 : 60_000,
    hookTimeout: 60_000,
  },
  fmt: { printWidth: 100, ignorePatterns: ["pnpm-lock.yaml", "scenarios/people"] },
  lint: { ignorePatterns: ["dist", "out", "packages/cli/author"], options: { typeAware: true } },
});
