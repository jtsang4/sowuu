import { createRequire } from "node:module";

declare const __SOWUU_VERSION__: string | undefined;

/** Where people get a new version of the desktop app. Leads to the newest one. */
export const RELEASES = "https://github.com/jtsang4/sowuu/releases/latest";

/** Replaced with the package version when the command line and the desktop app are built. */
export const VERSION: string =
  typeof __SOWUU_VERSION__ === "string"
    ? __SOWUU_VERSION__
    : (createRequire(import.meta.url)("../package.json") as { version: string }).version;
