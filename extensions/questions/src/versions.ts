import { createHash } from "node:crypto";
import { createReadStream, existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { Values } from "@sowuu/sdk";
import type { ChangedWhat } from "./changes.ts";
import { contentAt, meant, realFile } from "./places.ts";
import { sowuu } from "./program.ts";
import type { Reading } from "./places.ts";

/** Of a script below `skills`, or null if it is not there. */
export async function versionOf(root: string, script: string): Promise<string | null> {
  if (!existsSync(join(root, "skills", script))) return null;
  return sowuu(["run", "--show-version", realFile(root, `skills/${script}`)]);
}

async function hashFile(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

/** Files Sowuu ignores in resource directories, such as editor leftovers and Finder metadata. */
const IGNORED = /(^\.|~$|\.(tmp|swp|swx|crdownload|part)$|^(Thumbs\.db|desktop\.ini)$)/i;

async function digestInside(root: string, rel: string): Promise<string | null> {
  const actual = realFile(root, rel);
  const info = statSync(actual);
  if (info.isFile()) return hashFile(actual);
  if (!info.isDirectory()) return null;
  const files: string[] = [];
  const walk = (dir: string, prefix: string) => {
    for (const entry of readdirSync(dir).toSorted()) {
      if (IGNORED.test(entry)) continue;
      const next = `${prefix}/${entry}`;
      const target = realFile(root, next);
      const stat = statSync(target);
      if (stat.isDirectory()) walk(target, next);
      else if (stat.isFile()) files.push(next);
    }
  };
  walk(actual, rel);
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(`${file}\0${await hashFile(join(root, file))}\n`);
  }
  return hash.digest("hex");
}

/**
 * The revisions and file digests of the content that values name, because it can change after
 * somebody has seen it — even outside the context directory or before a scan runs.
 */
export async function usedBy(
  values: Values,
  root: string,
  reading: Reading,
): Promise<Record<string, string>> {
  const used: Record<string, string> = {};
  const decodePart = (part: string) => {
    try {
      return decodeURIComponent(part).normalize();
    } catch {
      return part.normalize();
    }
  };
  for (const value of Object.values(values).flat()) {
    if (typeof value !== "string") continue;
    const name = value.replace(/^"(.*)"$/, "$1");
    const isPath = /^(sowuu:\/\/|[~/.]|[a-z]:)/i.test(name);
    // A step can also name content by an address without the space, such as `note/plan`.
    const isShort = !isPath && /^[^/\n]+\/[^\n]+$/.test(name);
    if (!isPath && !isShort) continue;
    const places = isShort
      ? [name, `personal/${name}`].flatMap((path) => meant(join(root, path), root))
      : meant(name, root);
    if (places.length > 0) {
      for (const { path, part } of places) {
        const candidates = part
          ? [...new Set([part.normalize(), decodePart(part)])]
              .map((file) => `${path}/${file.replace(/^\/+/, "")}`)
              .filter((rel) => !rel.split(/[\\/]/).includes(".."))
          : [];
        const target =
          candidates.find((rel) => existsSync(join(root, rel))) ??
          (existsSync(join(root, path)) ? path : null);
        if (target) {
          const digest = await digestInside(root, target);
          if (digest) used[`disk:${target}`] = digest;
        }
        const found = await contentAt(path, reading).catch(() => null);
        if (!found) continue;
        used[found.resource.uri] = found.resource.revision;
        break;
      }
      continue;
    }
    if (!name.startsWith("sowuu://")) {
      const expanded = name.replace(/^~(?=[\\/]|$)/, homedir());
      const candidate = /^[a-z0-9-]+\//.test(name) ? join(root, name) : resolve(expanded);
      if (existsSync(candidate) && statSync(candidate).isFile()) {
        used[`file:${candidate}`] = await hashFile(candidate);
      }
    }
  }
  return used;
}

const isAttachmentKey = (key: string, allKeys: string[]): boolean => {
  if (!key.startsWith("disk:")) return false;
  const rel = key.slice("disk:".length);
  if (rel.endsWith("/index.md")) return false;
  return allKeys.some(
    (other) => other.startsWith("sowuu://") && rel.startsWith(`${other.slice("sowuu://".length)}/`),
  );
};

/** What differs between the script version shown to the person and what is on disk now. */
export function whatChanged(
  before: { version: string; uses?: Record<string, string> },
  after: { version: string; uses?: Record<string, string> },
): ChangedWhat | undefined {
  const bUses = before.uses ?? {};
  const aUses = after.uses ?? {};
  const keys = [...new Set([...Object.keys(bUses), ...Object.keys(aUses)])];
  const diff = keys.filter((k) => bUses[k] !== aUses[k]);
  const scriptChanged = before.version !== after.version;
  if (diff.length === 0) return scriptChanged ? "script" : undefined;
  if (scriptChanged) return undefined;
  const attachments = diff.filter((k) => isAttachmentKey(k, keys));
  const hasPage = diff.some((k) => {
    if (k.startsWith("sowuu://")) {
      const path = k.slice("sowuu://".length);
      const tracksPage = keys.includes(`disk:${path}`) || keys.includes(`disk:${path}/index.md`);
      const fromAttachment = attachments.some((a) => a.startsWith(`disk:${path}/`));
      return tracksPage || !fromAttachment;
    }
    if (!k.startsWith("disk:") || attachments.includes(k)) return false;
    const rel = k.slice("disk:".length).replace(/\/index\.md$/, "");
    return keys.includes(`sowuu://${rel}`);
  });
  if (hasPage) return "page";
  if (diff.some((k) => k.startsWith("file:") || k.startsWith("disk:"))) return "file";
  return undefined;
}
