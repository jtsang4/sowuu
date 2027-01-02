/** Puts a copy together from what Sowuu has and what this device found. The only place that does. */
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { join } from "node:path";
import type { FileContent, Resource, SourceContent, Values } from "@sowuu/sdk";
import { nameOf } from "./fetch.ts";
import type { Trouble } from "./fetch.ts";
import {
  CHECKS,
  commentsOf,
  dayOf,
  fileOf,
  mergeChecks,
  settle,
  sightings,
  stampOf,
  versionsIn,
} from "./versions.ts";
import type { Version } from "./versions.ts";

const COMMENTS = "comments.md";

/** Why the last check failed. It names the device, because that is where to log in. */
export type StoredTrouble = Trouble & { device: string; since: string };

/** What `details` in the frontmatter says. Only `Copy.content` writes it. */
export type Details = {
  origin?: "fetched" | "handed in";
  checked?: string;
  quiet?: boolean;
  note?: string;
  trouble?: StoredTrouble;
};

export const detailsOf = (stored: Resource | null): Details =>
  (stored?.meta.details as Details | undefined) ?? {};

export const hashOf = (text: string, comments = ""): string =>
  createHash("sha256").update(`${text}\0${comments}`).digest("hex").slice(0, 8);

/** The files of a text that a check found. */
export function checkedFiles(now: number, text: string, comments = ""): Record<string, string> {
  const name = `${stampOf(now)}-${hashOf(text, comments)}`;
  return {
    [fileOf(name)]: text,
    ...(comments && { [commentsOf(name)]: comments }),
  };
}

/** The file of a text that somebody handed in, with the day it is from if they said so. Today has a time. */
export function handedFile(now: number, text: string, day?: string): Record<string, string> {
  const when =
    day && day !== dayOf(new Date(now).toISOString()) ? day.replaceAll("-", "") : stampOf(now);
  return { [fileOf(`${when}-${hashOf(text)}.handed${day ? "-for" : ""}`)]: text };
}

/** Everything that belongs to a copy, as text by its path. */
export class Copy {
  readonly #stored: Resource | null;
  readonly #found: Map<string, string>;
  readonly checks: string;
  /** Those that stay, the oldest first. */
  readonly versions: Version[];

  constructor(stored: Resource | null, found = new Map<string, string>()) {
    this.#stored = stored;
    this.#found = found;
    this.checks = mergeChecks(this.#onDisk(CHECKS) ?? "", found.get(CHECKS) ?? "");
    const paths = [...(stored?.files.map((f) => f.path) ?? []), ...found.keys()];
    this.versions = settle(versionsIn(paths));
  }

  #onDisk(path: string): string | null {
    const full = this.#stored && join(this.#stored.dir, path);
    return full && fs.existsSync(full) ? fs.readFileSync(full, "utf8") : null;
  }

  text(path: string): string | null {
    return this.#found.get(path) ?? this.#onDisk(path);
  }

  get latest(): Version | undefined {
    return this.versions.at(-1);
  }

  textOf(version: Version | undefined): string | null {
    return version ? this.text(fileOf(version.name)) : null;
  }

  commentsOf(version: Version | undefined): string {
    return (version && this.text(commentsOf(version.name))) ?? "";
  }

  /** What this device found but the others cannot see yet. */
  get isBehind(): boolean {
    const has = new Set(
      versionsIn(this.#stored?.files.map((f) => f.path) ?? []).map((v) => v.name),
    );
    return this.versions.length !== has.size || this.versions.some((v) => !has.has(v.name));
  }

  /** What this device found and no longer has to remember. */
  get dropped(): string[] {
    const stays = new Set(this.#paths());
    return [...this.#found.keys()].filter((path) => !stays.has(path) && path !== CHECKS);
  }

  #paths(): string[] {
    return this.versions.flatMap((v) => [fileOf(v.name), commentsOf(v.name)]);
  }

  /** What to store, or null if that would change nothing. */
  content(
    url: string,
    state: { checking: string; trouble: StoredTrouble | null; note: string; quiet: boolean },
  ): SourceContent | null {
    const latest = this.latest;
    const text = this.textOf(latest);
    if (!latest || text === null) return null;
    const stored = this.#stored;
    const lastCheck = sightings(this.checks, []).at(-1)?.at;
    const details: Details = {
      origin: latest.handed ? "handed in" : "fetched",
      ...(lastCheck && { checked: lastCheck }),
      ...(state.quiet && { quiet: true }),
      ...(state.note && { note: state.note }),
      ...(state.trouble && { trouble: state.trouble }),
    };
    const meta: Values = { url, checking: state.checking, details };
    const same = (["url", "checking", "details"] as const).every(
      (name) => canonical(stored?.meta[name]) === canonical(meta[name]),
    );
    if (stored && same && !this.isBehind) return null;

    const own = /^(?:original\/|comments\.md$)/;
    const files: Record<string, FileContent> = this.checks ? { [CHECKS]: this.checks } : {};
    let isComplete = true;
    for (const path of this.#paths()) {
      const content = this.text(path);
      if (content !== null) files[path] = content;
      else if (stored?.files.some((f) => f.path === path)) isComplete = false;
    }
    const comments = this.commentsOf(latest);
    if (comments) files[COMMENTS] = comments;
    for (const { path } of stored?.files ?? []) {
      if (own.test(path) || path === "index.md") continue;
      try {
        files[path] = fs.readFileSync(join(stored!.dir, path));
      } catch {
        isComplete = false;
      }
    }
    // A file that is not on this device must not disappear. Only then, comments without text can stay behind.
    if (!isComplete && !comments) files[COMMENTS] = "";
    return {
      title: /^# +(.+)$/m.exec(text)?.[1]?.trim() ?? nameOf(url),
      meta,
      body: text,
      files,
      keepsFiles: !isComplete,
    };
  }
}

/** The same text for the same values, in whatever order the names are. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
      : v,
  ) ?? "";
