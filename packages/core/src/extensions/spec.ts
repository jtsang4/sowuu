import { existsSync } from "node:fs";
import { resolve } from "node:path";

/** Where an extension comes from. */
export type Spec =
  | { type: "npm"; name: string; range: string }
  | { type: "git"; url: string; directory: string; ref: string }
  | { type: "file"; path: string }
  | { type: "builtin"; name: string };

const NPM = /^(@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*(@[^@/\s]+)?$/i;

/**
 * - `npm:@me/thing@^1.2`, or just `@me/thing`
 * - `git:git@example.com:me/repo.git:packages/thing#v1.0`, `github:me/repo#main`, or an `https://…` URL
 * - `file:./thing`, or an existing path
 */
export function parseSpec(text: string): Spec {
  const input = text.trim();
  if (input.startsWith("builtin:")) return { type: "builtin", name: input.slice(8) };
  if (input.startsWith("file:")) return { type: "file", path: resolve(input.slice(5)) };
  if (/^\.{0,2}[\\/]|^[a-z]:[\\/]/i.test(input) && existsSync(input)) {
    return { type: "file", path: resolve(input) };
  }
  if (input.startsWith("github:")) return parseGit(`https://github.com/${input.slice(7)}`);
  if (input.startsWith("git:") && !input.startsWith("git://")) return parseGit(input.slice(4));
  if (/^(https?|ssh|git|file):\/\/|^[\w.-]+@[\w.-]+:/.test(input)) return parseGit(input);
  const name = input.replace(/^npm:/, "");
  if (!NPM.test(name)) throw new Error(`Not a valid extension source: ${text}`);
  const at = name.indexOf("@", 1);
  return at === -1
    ? { type: "npm", name, range: "latest" }
    : { type: "npm", name: name.slice(0, at), range: name.slice(at + 1) };
}

function parseGit(input: string): Spec {
  const [address = "", ref = "HEAD"] = input.split("#", 2);
  const split = /^(.*?\.git):(.+)$/.exec(address);
  const url = split?.[1] ?? address;
  const directory = (split?.[2] ?? "").replace(/^\/+|\/+$/g, "");
  if (url.startsWith("-") || ref.startsWith("-")) throw new Error("Not a valid Git address");
  if (directory.split("/").includes(".."))
    throw new Error("The directory must be in the repository");
  return { type: "git", url, directory, ref };
}

/** Where it comes from, whichever version. */
export function originOf(spec: Spec): string {
  if (spec.type === "npm") return formatSpec({ ...spec, range: "latest" });
  return formatSpec(spec.type === "git" ? { ...spec, ref: "HEAD" } : spec);
}

export function formatSpec(spec: Spec): string {
  switch (spec.type) {
    case "npm":
      return `npm:${spec.name}${spec.range === "latest" ? "" : `@${spec.range}`}`;
    case "git": {
      const directory = spec.directory ? `:${spec.directory}` : "";
      return `git:${spec.url}${directory}${spec.ref === "HEAD" ? "" : `#${spec.ref}`}`;
    }
    case "file":
      return `file:${spec.path}`;
    case "builtin":
      return `builtin:${spec.name}`;
  }
}
