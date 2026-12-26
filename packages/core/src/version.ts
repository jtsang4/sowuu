import { createRequire } from "node:module";

declare const __SOWUU_VERSION__: string | undefined;

/** Replaced with the package version when the command line and the desktop app are built. */
export const VERSION: string =
  typeof __SOWUU_VERSION__ === "string"
    ? __SOWUU_VERSION__
    : (createRequire(import.meta.url)("../package.json") as { version: string }).version;
