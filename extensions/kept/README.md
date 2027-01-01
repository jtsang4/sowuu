# Saved copies (`extensions/kept`)

Keeps named external links in Sowuu as searchable Markdown with synced version snapshots, comments, and changed passages.

## On-disk file layout of a saved copy

Each saved copy is an ordinary Sowuu resource directory under `personal/kept/<service>/<id>/`. Frontmatter `url` holds the full, openable web address of the source (per `docs/extensions.md`).

```text
personal/kept/<service>/<id>/
  index.md                                # current version (frontmatter + clean Markdown)
  comments.md                             # current comments / discussions (optional)
  original/
    versions.json                         # ordered manifest of retained versions (format 1)
    diff.json                             # latest changed passages and counted small edits
    v/
      20270101T090000Z-a1b2c3d4.md        # exact body at that version
      20270101T090000Z-a1b2c3d4.comments.md   # optional comments at that version
```

`original/` files stay out of full-text search, survive synced-resource garbage collection, and sync end-to-end encrypted to every device without changing Sowuu's revision format.

### `original/versions.json` schema

```json
{
  "format": 1,
  "url": "https://acme.feishu.cn/docx/doxcn123",
  "versions": [
    {
      "id": "20270101T090000Z-a1b2c3d4",
      "at": "2027-01-01T09:00:00.000Z",
      "title": "Retry Spec",
      "hash": "a1b2c3d4...",
      "file": "original/v/20270101T090000Z-a1b2c3d4.md",
      "commentsFile": "original/v/20270101T090000Z-a1b2c3d4.comments.md",
      "origin": "fetched",
      "change": "initial"
    }
  ]
}
```

- `origin`: `"fetched"` (pulled automatically or on read) or `"handed-in"` (supplied via `--from` or `--stdin`).
- `change`: `"initial"`, `"changed"` (notable change), or `"small"` (small edit such as typo/spacing).
- At most 24 versions are retained per resource: always the first version, always the newest 12, and thinned deterministically in between (small edits before notable changes, fetched before handed-in/pinned, smallest time gap to neighbors first, ties by `id`) so two devices never disagree.

## Answering "what did it say on that day?" without importing this extension

Any tool or extension (such as `explore/rests-on`) can read any resource directory that contains `original/versions.json` with this small standalone function:

```ts
import * as fs from "node:fs";
import { join } from "node:path";

interface VersionEntry {
  id: string;
  at: string;
  title: string;
  hash: string;
  file: string;
  commentsFile?: string;
  origin: "fetched" | "handed-in";
  change: "initial" | "changed" | "small";
}

export function versionAtDir(resourceDir: string, dateOrTime: string) {
  const raw = fs.readFileSync(join(resourceDir, "original/versions.json"), "utf8");
  const { versions } = JSON.parse(raw) as { versions: VersionEntry[] };
  const target = /^\d{4}-\d{2}-\d{2}$/.test(dateOrTime)
    ? new Date(`${dateOrTime}T23:59:59.999`).getTime()
    : Date.parse(dateOrTime);
  const sorted = [...versions].sort(
    (a, b) => Date.parse(a.at) - Date.parse(b.at) || (a.id < b.id ? -1 : 1),
  );
  let chosen: VersionEntry | undefined;
  for (const v of sorted) {
    if (Date.parse(v.at) <= target) chosen = v;
    else break;
  }
  if (!chosen) return { found: false as const, firstAt: sorted[0]?.at ?? null };
  const latest = sorted.at(-1)!;
  return {
    found: true as const,
    version: chosen,
    text: fs.readFileSync(join(resourceDir, chosen.file), "utf8"),
    comments: chosen.commentsFile
      ? fs.readFileSync(join(resourceDir, chosen.commentsFile), "utf8")
      : null,
    latest,
    changedSince: chosen.id !== latest.id && chosen.hash !== latest.hash,
  };
}
```
