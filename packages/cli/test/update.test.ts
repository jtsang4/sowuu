import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { satisfies, validRange } from "semver";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { findInstallation } from "../src/update.ts";

const windows = process.platform === "win32";
let dir = "";
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "sowuu-update-")));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function files(...paths: string[]): void {
  for (const path of paths) {
    fs.mkdirSync(dirname(join(dir, path)), { recursive: true });
    fs.writeFileSync(join(dir, path), "");
  }
}

function link(path: string, target: string): void {
  fs.mkdirSync(dirname(join(dir, path)), { recursive: true });
  const isDirectory = fs.statSync(join(dir, target)).isDirectory();
  fs.symlinkSync(join(dir, target), join(dir, path), isDirectory ? "junction" : "file");
}

/** What a package manager starts: a link in its directory of programs, or on Windows the file itself. */
function program(bin: string, main: string): string {
  if (windows) return join(dir, main);
  link(bin, main);
  return join(dir, bin);
}

test("a copy from npm is updated with npm", () => {
  // On Windows the directory of programs is the prefix itself, beside its `node_modules`.
  const root = windows ? "prefix" : "prefix/lib";
  const main = `${root}/node_modules/sowuu/dist/main.mjs`;
  files(main, `${root}/node_modules/sowuu/package.json`, ...(windows ? ["prefix/sowuu.cmd"] : []));
  const script = program("prefix/bin/sowuu", main);
  expect(findInstallation(script)).toEqual({ by: "npm", root: join(dir, root) });
});

test("a copy from bun is updated with bun", () => {
  const main = ".bun/install/global/node_modules/sowuu/dist/main.mjs";
  files(main, ".bun/install/global/bun.lock", ".bun/install/global/package.json");
  const script = program(".bun/bin/sowuu", main);
  expect(findInstallation(script)).toEqual({ by: "bun", root: join(dir, ".bun/install/global") });
});

test("a copy from pnpm 12 is updated with pnpm, though its files are in the store", () => {
  const store = "pnpm/store/v11/links/@/sowuu/0.9.0/9f2c/node_modules/sowuu";
  files(`${store}/dist/main.mjs`, `${store}/package.json`);
  const global = "pnpm/global/v11/7d80-18f648f2b75ad668-0";
  files(`${global}/pnpm-lock.yaml`, `${global}/package.json`);
  link(`${global}/node_modules/sowuu`, store);
  link("pnpm/global/v11/5d0a", global);
  const script = join(dir, "pnpm/global/v11/5d0a/node_modules/sowuu/dist/main.mjs");
  expect(findInstallation(script)).toEqual({ by: "pnpm", root: join(dir, "pnpm/global/v11/5d0a") });
});

test("a copy from pnpm 10 is updated with pnpm, though it starts the path with the version", () => {
  const versioned = "pnpm/global/5/.pnpm/sowuu@1.0.0/node_modules/sowuu";
  files(`${versioned}/dist/main.mjs`, "pnpm/global/5/pnpm-lock.yaml", "pnpm/global/5/package.json");
  const script = join(dir, versioned, "dist/main.mjs");
  // Not mistaken for npm while the link that pnpm makes is missing.
  expect(findInstallation(script)).toMatchObject({ by: "unknown" });
  link("pnpm/global/5/node_modules/sowuu", versioned);
  expect(findInstallation(script)).toEqual({ by: "pnpm", root: join(dir, "pnpm/global/5") });
});

test("a copy that bunx, npx or pnpm dlx runs is not installed", () => {
  for (const script of [
    "/private/tmp/.bunx-501/sowuu@0.1.2/node_modules/sowuu/dist/main.mjs",
    "/home/me/.npm/_npx/3c1f/node_modules/.bin/sowuu",
    "/home/me/.cache/pnpm/dlx/5f1a/18f4/node_modules/sowuu/dist/main.mjs",
    "C:\\Users\\me\\AppData\\Local\\npm-cache\\_npx\\3c1f\\node_modules\\sowuu\\dist\\main.mjs",
  ]) {
    expect(findInstallation(script)).toEqual({ by: "cache" });
  }
});

test("a dependency of a project or a checkout is left to whoever installed it", () => {
  const main = "project/node_modules/sowuu/dist/main.mjs";
  files(main, "project/package.json", "project/package-lock.json");
  const script = program("project/node_modules/.bin/sowuu", main);
  expect(findInstallation(script)).toMatchObject({ by: "unknown" });

  files("sowuu/packages/cli/dist/main.mjs");
  const checkout = join(dir, "sowuu/packages/cli/dist/main.mjs");
  expect(findInstallation(checkout)).toEqual({ by: "unknown", path: checkout });
});

test("the Node.js that a version needs is a range that this Node.js meets", () => {
  const url = new URL("../package.json", import.meta.url);
  const { engines } = JSON.parse(fs.readFileSync(url, "utf8")) as { engines: { node: string } };
  expect(validRange(engines.node)).not.toBeNull();
  expect(satisfies(process.versions.node, engines.node)).toBe(true);
});
