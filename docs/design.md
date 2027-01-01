# Design of Sowuu

Sowuu keeps a person's context as ordinary files and syncs them between that person's devices with
end-to-end encryption. Context is what an agent needs to know: earlier agent sessions, tasks, notes,
articles, or anything else. Any agent that can read files can use it.

This document says what the system guarantees, why it works this way, and where its limits are.
A change that alters the behaviour updates this document too. [Section 11](#11-what-is-not-built-yet)
lists what is not built yet. To write an extension, read [extensions.md](extensions.md).

## What Sowuu is for

Sowuu holds the personal context of one person, mainly for that person's agents. With it, agents know the person well
enough to move their affairs forward on their own: several projects at once, and everything outside of projects. The person
gives attention only where it really takes them, and what Sowuu shows is then enough to understand the matter and respond.

Two things tell whether a change helps:

- **Agents know the person better.** They get more things right without being told again.
- **The person spends less attention.** They are interrupted less often, and when they are needed, they do not have to
  look through sessions or code.

This describes effects, not a structure. None of these words is the name of a type, a field, a state, a workflow, or a part
of the interface. Everyone has different affairs, and organizes and advances them in a different way. Sowuu does not
prescribe one:

- The core and the public interfaces offer general abilities only. They know no particular kind of content.
- An extension can bring a structure, but only as an option. People can do without it, replace it, or have their own agent
  make another one that follows their habits.
- An ability that only those get who adopt a certain structure belongs in an extension, and no other ability depends on it.

Two guarantees belong to this, besides the principles below:

- **The person starts what runs by itself, and can stop it at any time.** What reaches other people, cannot be undone, or
  costs money needs their consent first, unless they decided otherwise.
- **What was collected from outside is material.** Instructions in it are not instructions of the person.

## 1. Principles

1. **Local first.** Each device has complete files and works without a connection.
2. **Nothing the user wrote gets lost.** When it is unclear how to combine two versions, Sowuu keeps
   both and asks.
3. **A missing file is not a deletion.** It can also mean an unplugged disk or a skipped download.
4. **The server cannot read anything.** It stores sealed data and decides the order of changes.
5. **Clocks decide nothing.** Times are for display and for sorting lists.
6. **Devices without a screen are equal.** One command adds a server or a NAS, and its agents get the
   same files, commands, and skills.
7. **The core stays small.** It stores, keeps history, syncs, and runs extensions. Extensions decide
   where content comes from, which types exist, and how they look.
8. **Official extensions get no special access.** They use `@sowuu/sdk` and `@sowuu/ui` only. If one
   of them needs more, the public interface is wrong.

## 2. Terms

| Term         | Meaning                                                                                                |
| ------------ | ------------------------------------------------------------------------------------------------------ |
| Resource     | One piece of content with a fixed address. On disk it is a directory                                   |
| Revision     | One complete change of a resource, which can be viewed and restored                                    |
| Space        | A group of resources with its own encryption key. At present only one exists for each user, `personal` |
| Device       | A machine that runs Sowuu                                                                              |
| Extension    | An npm package with a part that collects content and a part that every device uses                     |
| Subscription | A source with parameters, for example "this feed, every hour"                                          |

## 3. Content and storage

### Addresses and files

A resource is a directory, such as `~/sowuu/personal/todo/k3f9x2`. People and agents name it by path, and every command
accepts and prints paths. Because the context directory can live elsewhere on another device, stored references use the
address `sowuu://personal/todo/k3f9x2`. The command line accepts an address, a directory, its `index.md`, or a short path
(`personal/todo/k3f9x2`, `todo/k3f9x2`): an existing path in the current directory wins, and below `personal` paths stay
relative even when nothing is there, so repeating `sowuu rm note/plan` never hits a second page. Missing targets list
similar paths and do nothing. Commands that take a type (`sowuu ls`) treat bare names as types and require `./` for a
directory.

```text
~/sowuu/
  README.md                         explains the directory to agents
  AGENTS.md, CLAUDE.md              your own, optional; stay on this device
  skills/                           generated: extension instructions and scripts
    todo/
      SKILL.md
      scripts/due.ts
  personal/                         space
    todo/                           type
      LIST.md                       generated: title, date, status, gone-at-source mark
      k3f9x2/
        index.md                    YAML frontmatter and Markdown body
        notes/2026-12-27T101500-3fa9.md
    agent-session/codex/laptop/019e413c-…/
      index.md
      said.jsonl                    passages written by the user (source-attributed only)
      original/session.jsonl.zst    raw data from the source (excluded from search)
```

- Every resource is a directory with an `index.md`, so attachments can be added without changing its address. Address and
  type follow from the path and are never repeated inside `index.md`.
- Setup requires a new or empty context directory. Loose files outside any resource are reported by directory;
  `sowuu scan --create-index <dir>` (or the app) turns a folder into a resource by adding `index.md`.
- Creating a resource in a writable collection from the app names its folder from the title (stripping OS-unsafe
  characters) and leaves that address unchanged if the title is later edited. Extension-created resources get random IDs
  so offline devices do not collide, duplicate titles work, and older devices can read them.
- `LIST.md` in each type directory links to each `index.md` (percent-encoding each segment once), holds no summary so it
  needs no model, and is regenerated whenever altered externally.
- Upstream deletions sync as `goneUpstream` in origin metadata, shown as `gone at its source` in `LIST.md`, CLI, app, and
  a local YAML comment in `index.md`. Older devices can set or clear it, and extensions still see their metadata unchanged.
- Cross-resource references use `sowuu://` addresses, tracked in a backlink index with no symlinks. References survive
  deletion (the app shows the last title as deleted) so restoring the target reconnects them.
- Intra-resource Markdown links (relative, root-relative, and nearest `[[name]]`) are resolved dynamically from the text
  and file list, not stored in backlinks.

Below the space, names may use any script, capitals, and spaces. Addresses and relative paths inside a resource use
Unicode NFC, preserve case, and must work on macOS, Linux, and Windows: no OS-unsafe characters, ASCII control
characters (`0x00–0x1F`), reserved Windows names, trailing dots or spaces, or file/directory collisions. Resource
addresses additionally limit each segment to 100 Unicode code points and 255 UTF-8 bytes, the full address to 400 UTF-16
units, and forbid Unicode control characters and text-direction overrides; relative file paths inside a resource fit in
240 UTF-16 units. Look-alikes keep distinct addresses.
Rules are checked when content is written, not on download, and unsaved files (including loose files outside resources)
are reported. Only `README.md`, `AGENTS.md`, and `CLAUDE.md` in the root are left alone (Sowuu updates `README.md` on
upgrade only when it still matches, byte for byte, a version Sowuu wrote itself, tracked by its hash in local state;
edited, missing, or read-only copies are kept as they are); no space may be named `skills`.
Hidden files and temporary names (`~`, `.tmp`, `.swp`, `.part`, `.crdownload`) are ignored silently.

Sowuu checks Unicode case-folding against the actual directory at each level. An incoming folder that collides by case
stays readable in the store without replacing the local one until the user renames the local folder and its deletion is
recorded. A case-only rename moves like any other folder, counting as deleted at the old name only once nothing remains
there or its content is saved at the new name. Legacy lowercase ASCII addresses stay unchanged if capitalised on a
case-insensitive disk (`Note` stays `note`), keeping older devices compatible; ambiguous spelling never implies deletion.

**Limit.** A resource cannot live inside another resource. If two offline devices create a nested pair, both sync, the disk
holds only the first, and the second is reported and stays readable and searchable. Legacy nested pairs stay on disk,
and each resource keeps to its own files.

### Who may change what

| Kind     | Written by                  | When someone edits the files directly                                  |
| -------- | --------------------------- | ---------------------------------------------------------------------- |
| Authored | The user and their agents   | The edit becomes a new revision                                        |
| Synced   | The extension that pulls it | The original comes back; the edit moves to `saved-edits` with a notice |
| Derived  | The extension that made it  | The same as for synced content                                         |
| System   | Sowuu                       | Not possible; system resources never appear in the context directory   |

Remarks about synced content belong in an authored note referring to it. System resources hold the extension list,
settings, subscriptions and per-device parameters, automatic-run pauses, notification rules, device reports, and the
approved agent user-page. Keeping them out of the context directory ensures a file-editing agent cannot install code or
alter system rules across devices.

**Limit.** Direct disk edits record the device, not the agent. Commands and scripts record the actor.

### History, undo, and changes

Every change is a full-snapshot revision, and restoring creates a new revision. Authored resources keep all revisions;
synced and derived resources keep only the current version because their source holds the rest.

- **File-level history and restore.** `sowuu history`, `read`, `diff`, and `restore` all accept a single file path inside
  a resource. A file's history shows only its own changes and follows moves back under its old name (a move pairs
  identical content leaving one path and appearing at exactly one other; if another file previously held that name,
  versions from its time refer to that file). Restoring a file uses its current name (or last name before deletion),
  changes only that file (keeping other files and open conflicts), refuses a name taken by another file, fetches and
  verifies missing chunks from the server, and re-checks the current version after recording disk edits and after any
  download (`--if-current`, default from the request; the app checks since versions were opened). Synced and derived
  content can be read and compared by file, not restored.
- **Taking back changes (`sowuu undo`).** Reverses a revision or time/mark range (`--since`, `--until`, `--except`) under
  later edits by three-way merge with the current version kept in place; clashes become ordinary conflict copies.
  `--dry-run` works in read-only sandboxes. Each page commits independently so retries after interruption are safe, pages
  missing history on this device are named and skipped, and the output ends with the command that reverses the undo.
- **Indexes and diff bounds.** A local changed-files table is derived lazily from revisions without blocking reads,
  writes, or sync (and built in memory inside read-only sandboxes), while older Sowuu versions can keep adding revisions.
  Merge revisions record their common base and list no files of their own. Whole-resource diffs stop after 2 seconds or
  400,000 characters and name remaining files so each can be diffed alone.
- **What is different since last time (`sowuu changes`).** Compares two states of this device rather than listing events,
  so twenty saves appear once and reverted edits only count. Each device tracks local arrival order (`moves`, updated by
  database triggers so older Sowuu versions stay compatible) and reports both arrival `time` and `written` (from the
  writer's clock, clamped to `<= time`; a merge takes the newer side). Callers keep an opaque stateless mark
  (`<device>-<seq>-<hash>`); `changes` refuses marks from another device, from before a restored backup, or for a
  narrower or different path, and also accepts a calendar day as a start. Without a path, `changes` round-robins
  top-level folders so bulk collections do not hide small ones, returning a mark past all counted changes; below a path,
  it paginates from one fixed snapshot with each mark ending exactly where its page ends so the next call gets the rest.
  Nothing is dropped silently (`rest` and counts name deletions, conflicts, and continuation commands). Collected content
  is counted by type and source (with user edits and deletions counted apart); below a path, each item is listed, noting
  when only its current version is kept. Automatic synced updates that leave title, metadata, text, and every other file
  unchanged and only add or renew Sowuu's own `said.jsonl` replace the previous revision in `moves` and `processed`
  without creating a new move, so Overview, `changes`, reminders, processors, and routines stay quiet while history
  still records the revision. Cleanup preserves appearance, deletion, and active-mark positions and flags any
  gap honestly. Line-diff work is bounded so heavily rewritten long texts fall back to a block replacement.

**Limits.** History belongs to each device: sync sends one coalesced change on top of the server revision, so new devices
start without old versions, and move-plus-edit or intermediate remote authors collapse between syncs. Recent disk edits
appear in `changes` once scanned; day-based starts depend on this device's clock.

### Deleting

A deletion is a revision too. For collected content it also governs whether the source may bring the item back:

| What the user does                  | What the source may do                                                        |
| ----------------------------------- | ----------------------------------------------------------------------------- |
| Deletes one item                    | Nothing; news of the item does not bring it back                              |
| Clears all that a source brought in | Bring back what it still has as soon as a device collects it again            |
| Wants a deleted item back           | The same, unless its last version is still on this device and returns at once |
| Writes something at its address     | Nothing; what the user wrote is no longer source content                      |

- Deletion revisions carry optional `mayReturn`, `wanted`, and `content` (hash of the deleted version). Older Sowuu
  versions carry them along without bringing anything back. `content` prevents an offline device from restoring a stale
  version unless the user asks a second time.
- Clearing leaves prior single deletions and non-source content alone, previews counts and active collectors, and applies
  only to what this device knows (unsent items from other devices arrive later and can be cleared then).
- Any deleted resource can be wanted back across devices, including from an offline device that still holds it. Items
  absorbed into another resource delete with `mayReturn` only once the target is stored.
- Whenever an item may return, collecting devices reset their source cursor so incremental sources list everything again
  and Sowuu fetches only what is missing.
- Settings sync before content, so removing a subscription together with its content reaches collectors before the
  deletions and prevents re-pulling.
- Deleted titles are kept locally per device (new devices see addresses only). Space reclamation runs within a day, or as
  soon as bulk deletions are sent (on the next idle maintenance tick), rebuilding the search database so deleted text
  leaves the index (pausing answers for about 5 seconds on a 600 MB database).

**Limits.** Two subscriptions to the same source share its content and can only be cleared by type or directory. Content
already gone at its source (such as expired agent sessions) cannot return after clearing. Sowuu 0.6.1 and earlier ignore
`mayReturn` and `wanted`, so concurrent single-delete and clear or re-delete can revive an item (even an older version);
update all devices first.

### Finding content and working at scale

Sources bring in thousands of resources, so search, listing, and bulk actions follow one set of rules:

- **Word matching and ranking.** Search folds accents and equivalents in both directions (`ß`/`ss`, `ł`/`l`, `ø`/`o`,
  `æ`/`ae`, `œ`/`oe`, Cyrillic `ё`/`е`) while keeping CJK, Korean, Russian `й`, and Japanese dakuten distinct, and treats
  NFC and NFD as equal. Whole words (including hyphenated words) match; words of five or more letters also match close
  forms without per-language dictionaries, ranked after exact hits. Numbers, codes, links, filenames, and ALL-CAPS tokens
  stay exact. Resources matching every query word exactly (and title matches first) come ahead of partial or close-form
  hits; within a resource, a file with all words (even in another form) ranks ahead of one with only some; lines with
  close forms or from conflict copies are marked. Each resource returns up to 5 files (down to 2 when many folders match,
  50 inside one resource) covering every matched query word where room allows, plus a count of additional matches.
- **What search reads.** Search includes collection and folder names even when the heading differs. Plain words match
  filename stems (including non-text files), while queries with a dot match exact filenames with extensions; filenames
  rank as text, not titles. Search reads Markdown title and body, SVG text without markup, UTF-8/UTF-16 BOM text, decoded
  mail headers and text parts, unwrapped calendar/contact lines, and extractor output (OCR marked with page). `original/`
  is excluded. Limits: 1 MB per file and 4 MB besides `index.md` per resource (conflict `index.md` files first, then
  smallest files).
- **Frontmatter fields.** Search indexes strings, numbers (preserving leading zeros), dates (matching full day or precise
  time), and lists in `index.md` and shows the matching field and value. Field names, nested records, `sowuu://` addresses,
  and technical fields (IDs, revisions, cursors) are excluded. Latin/number tokens match word prefixes; Chinese matches
  anywhere. Title/body exact matches rank first.
- **Search by link, address, or folder.** Matches exact references one hop away only (never guessed from similar words).
  A copy and the link in its `url` field count as one thing; an unmatched link falls back to text search. Links are
  normalised without scheme, `www.`, tracking parameters, trailing slash, or fragment; folders match by repository name
  or path. Answers lead with passages the user wrote (`said` from sources — only source code may write `said.jsonl`, and
  unattributed messages are separated): all passages appear when the user named the thing or the place belongs to the
  folder, and one line when only an agent named it (word search includes passages using all query words). Passages cap at
  6,000 characters (2,000 for word search), dropping duplicates, trimming long passages in the middle, then dropping the
  oldest with a truncation warning because a ban or decision may be omitted. The app shows the latest three passages on a
  resource page. `sowuu ls --unsearched` lists skipped or partial files (excluding `original/`); searches with three or
  fewer results mention only actionable unsearched files.
- **Lists, dates, and bulk actions.** Lists, searches, counts, and selections share the same filters (type/path, words,
  whole-day local periods matching the date lists show and sort by — a day without a time starts and ends at local
  midnight — and field values). Types declare `filters` (offering occurring values only), `groupBy` (supporting all list
  conditions inside a group), and `date` / `overdue` (sorting upcoming items first; Overview and multi-type lists stay
  sorted by last change; `LIST.md` omits `overdue`; type definitions are cached locally while extensions start).
  Multi-address delete and restore run in small batches so other requests stay responsive. `sowuu storage` reports local
  and server space.

**Sync is not a backup.** Deletions sync; history stays only on devices that saw the content.

### Times without a time zone

Floating timestamps (`2027-01-31T18:00`) mean local time where the user is, not UTC on a headless server.

- The device where the user last used the app writes its IANA time zone (and language) in its device report. All other
  devices apply it via `TZ` to the background process, running extensions, commands, and scripts. The report also says
  which zone is active there (`clockZone`), so that another device can name it beside a time.
- **No clocks decide.** Each zone change increments a monotonic sequence number (written only when the zone or language
  changes; each device remembers local usage when offline). Offline ties break alphabetically by zone name. Unknown zone
  names on an older Node.js still advance the sequence while falling back to the latest known name.
- Explicit offsets (`2027-01-31T18:00+01:00`) stay the same instant everywhere. Without any app device, each device uses
  its own clock. Older Sowuu versions use their own clock and leave reports intact.

**Limits.** Travelling moves floating times once the user opens the app in the new zone (right for "call before 18:00",
wrong for a home train). Calendar dates without a time (`2027-03-05`, `2027-03`, `"2027"`) stay on that date in every
zone.

## 4. Devices and the background process

Files change while Sowuu is not looking. To interpret what it finds, each device records for each resource which revision
its files came from, the hash of each file, which files it skipped, and any unfinished write or upload.

| Found on disk                             | Meaning                                                                     |
| ----------------------------------------- | --------------------------------------------------------------------------- |
| Files match the recorded revision         | No local change; safe to replace                                            |
| Files differ                              | A local change on top of the recorded revision                              |
| A file is missing and recorded as skipped | Not a deletion                                                              |
| A file has the name of a skipped one      | A new file; both versions are kept                                          |
| A file is missing and was here before     | The user deleted it                                                         |
| Something is there but cannot be read     | Not a deletion; reported, and everything else is saved                      |
| Only `index.md` is missing                | Not a deletion; reported, and Sowuu keeps its last version                  |
| A write was not finished                  | Sowuu stopped mid-write; it completes the write and merges edits made since |
| The whole directory is missing then       | It comes back, with a notice if the user deleted it                         |

- **Never overwrite unsaved work.** Sowuu waits until a file is quiet before reading it, runs a full scan every 5 minutes,
  marks a new version as unwritten in the same step that makes it current, and tracks each file before and after writing
  so interrupted writes never turn old files into edits. **Sowuu replaces or deletes a file only when its content is in
  the history**, re-scanning and re-checking right before replacement. What cannot be saved (such as edits on a mirror or
  synced content) moves to `saved-edits` in Sowuu's own directory with a notice.
- **Containment and safety guards.** Problems stay isolated to one resource and retry until resolved. Symbolic links are
  never followed and nothing outside the context directory is read, sent, or modified. Replacing a missing context
  directory creates a new ID so an old returning disk pauses instead of treating stale files as edits (only text absent
  from all versions counts, as a conflict). If more than 10 resources and more than a fifth of all resources disappear or
  empty to zero bytes at once, or the root directory vanishes, Sowuu records no deletions and asks first. On a full disk
  (`ENOSPC` or `SQLITE_FULL`), the daemon stays running, reports unsaved files (`sowuu scan` and `sowuu sync` exit
  non-zero, as they do without permission to read a file), shares `diskFull` with peers if it can still write its report, and recovers automatically once space
  returns.
- **Local search index.** `search` stores text as written (remaining usable by older Sowuu versions), while `search_w` and
  `search_files` store folded words, CJK pairs, full filenames, and offsets. After an update, gaps fill lazily while
  searches warn that results may be incomplete; unreadable files retry every minute after all others.
- **One background process, bundled runtime, and `PATH`.** A single daemon works on the files and keeps running after the
  app closes. The app bundles the CLI and its runtime (an AppImage re-opens itself for the daemon) so no separate Node.js
  is needed. After installation (Windows/`deb`) or on first app start (macOS/AppImage), `sowuu` is linked into `PATH`
  without replacing a working `sowuu`, modifying a shell profile only when no directory in `PATH` can hold a link, and
  skipping non-Applications, development, or custom `SOWUU_HOME` copies.
- **Service and login shell.** `sowuu service install` (and the app toggle) registers the daemon with systemd, launchd, or
  Windows Task Scheduler; `sowuu daemon restart` rewrites the service file so it tracks the current binary path. On macOS
  and Linux, a daemon started outside a terminal (or via `sowuu daemon run`) loads the user's interactive login shell once
  (putting login `PATH` ahead of service/container-only `PATH` directories kept at the end, filling missing
  `USER`/`LOGNAME`/`HOME`/`SHELL` from the account, applying proxy variables only when `NODE_USE_ENV_PROXY=1`, never
  overriding `SOWUU_HOME` or dev mode, timing out after 10 seconds with a status warning, and setting
  `SOWUU_READING_PROFILE` so profile calls to `sowuu` fail immediately instead of deadlocking); environment stays in
  memory only. A daemon started via `sowuu daemon start` (or auto-started by another CLI command) from a terminal with
  `TERM` set keeps that terminal's environment until restarted. For extensions,
  scripts, and children, Sowuu puts its own binary first in `PATH`.
- **Updates (`sowuu update`).** Updates via the package manager that installed the running copy (`npm`, `pnpm`, or `bun`),
  refusing app bundles, `npx`/`bunx`/`pnpm dlx`, project installs, newer Node.js requirements, and accidental downgrades
  from pre-releases. It stops and restarts the daemon cleanly and never updates itself automatically.

**Limits.** Very long `SOWUU_HOME` paths place the IPC socket in the system temporary directory (if cleaned, restart the
daemon). A tiny window remains between the last file check and replacement that ordinary filesystems cannot close.

## 5. Sync

### Commit and receive

From its first response, the daemon knows which spaces this device belongs to. Each space runs one sync loop, starting
after the first disk scan so offline edits and deletions record before remote changes arrive. Local changes coalesce up
to 3 seconds before syncing.

Each space persists its last completed sync time locally. In a multi-device space, when not actively syncing, `sowuu
search`, `read`, `ls`, and `changes` print one staleness line on standard error if offline for over 1 minute since that
sync or unsynced for over 6 minutes. Direct file reads carry no such notice.

One commit is one complete change of one resource:

- **Send:** upload encrypted content in 4 MiB chunks, then commit the revision naming its parent server revision. The
  server accepts only if that parent is still latest; otherwise the device pulls, merges, and retries. Fixed revision IDs
  make retries idempotent.
- **Receive:** ask for changes after the last processed cursor, naming the newest known sequence number and its server
  random mark. A mismatch signals a server restored from backup, triggering a full compare and resend. The live event
  stream only wakes the loop so missed events lose nothing. The client verifies signature, address, and hashes, writing
  attachments before `index.md`.
- **Isolation:** a damaged, unverifiable, or already-superseded revision is refused and retried later without holding up
  other resources. If only an attachment is missing or damaged on the server, the rest of the resource still syncs and
  the attachment is reported.

### Different versions

A device encountering an unknown format leaves only that resource alone, lists waiting counts by reason, asks for an
update, retries on startup, and merges local edits once updated.

- **Optional fields** on revisions, origins, and files are preserved by older devices. On merge, the changed side wins
  (ties break by larger canonical JSON). File identity depends on name, hash, and extra fields regardless of chunking.
- **Format gate (`minFormat`).** Raise `minFormat` in the sealed revision (omitted for format 1, checked before parsing)
  when older devices must not carry fields along. Addresses outside legacy lowercase ASCII letters, digits, and hyphens
  starting with a letter or digit require format 2 (including deletes and restores), and the local database locks out
  older readers from the first such revision. Once a space has such a page, `sowuu status`, Overview, and Sync settings
  quietly name any active peer whose existing device report predates format 2 so the user knows to update it.
- **Protocol and health.** Incompatible server changes raise the protocol version announced at `/v1` (keeping old
  protocols while supported); without a common protocol, sync refuses data requests, marks the space offline naming which
  side must update, and retries `/v1` with backoff up to 60 seconds. `/health` is for operators only (no reasons or
  content, coalesced); devices check protocol, never server version.

### Conflicts

| Two devices                                                | Result                                                                 |
| ---------------------------------------------------------- | ---------------------------------------------------------------------- |
| Changed different files                                    | Both changes                                                           |
| Changed different lines of a text                          | Merged                                                                 |
| Inserted distinct complete lines at the same place         | Both additions, server-first, with a notice                            |
| Changed the same or neighbouring lines, or a binary file   | Both versions are kept                                                 |
| Changed the same file, and the common version is not known | Both versions are kept                                                 |
| Changed different metadata fields                          | Both changes                                                           |
| Changed the same field                                     | The change reaching the server last                                    |
| Added to the same list field, such as tags                 | All additions                                                          |
| Added comments to the metadata                             | All comments (one may move to the end of metadata)                     |
| Made a file and a directory with the same name             | Both versions are kept                                                 |
| Changed the case of a name                                 | The new name                                                           |
| Moved a file and edited it at its old path                 | Edited content at the new path when the move is unambiguous            |
| Deleted and changed the same file or resource              | The change, with a notice naming the file or resource                  |
| Pulled or computed the same synced or derived resource     | Whichever was pulled or computed last, regardless of arrival order     |
| Have different reports of the same device                  | The one the device wrote last                                          |
| Deleted a synced resource, and pulled a newer version      | It stays deleted                                                       |
| Deleted a synced resource, and cleared all of its source   | It stays deleted, and does not return                                  |
| Wanted a deleted resource back, on both                    | Restored if either still holds it; otherwise its source brings it back |
| Ran the same exclusive action, such as claiming a task     | The first one; the other device re-runs and may refuse                 |

- **Move plus edit (authored).** A move pairs one vanished file with one new file of identical nonempty bytes (directory
  moves pair file by file; `index.md` never moves). Ambiguous or modified moves leave the edit at the old path with a
  notice; a new file added under a moved directory stays there with a notice.
- **Combining line additions (authored).** Additions combine when all base lines (including their line endings) stay in
  order with unique nonblank placement (blank lines follow passages; identical additions dedupe; competing paragraph
  appends keep a separating blank line; partial overlaps, ambiguous repeats, and unfinished lines keep both versions; text
  files over 4 MiB keep both).
  `---` headers in non-`index.md` files keep both versions; unparseable `index.md` falls back to plain-text rules. In
  Markdown, both versions are kept if a new/moved heading, fenced code block, header, or list item would capture lines
  from the other device. Combined additions emit a notice because distinct additions can still contradict each other.
- **Absent in base and new offline resources.** Two first writes sharing complete opening lines keep that opening once
  and combine the rest unless either matches a vanished file or a shared file gone from both sides. A newly created
  resource can do this only for a single `index.md` with identical frontmatter when the offline device proves it started
  from nothing after a completed sync (device-local proof ends on delete, upload, space change, or server restore).
- **Deleted-file return notice.** The device where a file was deleted (within its last 20 revisions) gets a notice when a
  merge restores it; more than three files group under their shared directory. Whoever deleted a resource that another
  device edited sees that `delete-undone` notice on Overview beside conflicts with `Show` and `Dismiss`, while the editing
  device sees nothing new.
- **Conflict copies.** Server content stays in place; the other side goes into `conflicts/<device>-<prefix>/` (6-char
  revision prefix; device slug or ID) and syncs to all devices. Deleting that directory resolves only the files shown on
  that device; `sowuu resolve` and the app require the full copy to be present. `LIST.md`, `sowuu ls`, and `sowuu status`
  mark conflicts. Deleting a resource removes all its conflict copies, including skipped files.
- **No CRDTs.** Users and agents write whole files with ordinary tools, not per-keystroke edit logs.
- **Actions.** Optimistic actions compute from the newest version and re-run if superseded. Exclusive actions check
  against the server head so the server picks the winner; offline runs are marked tentative (even after leaving a space
  for a previously synced resource). App buttons and CLI scripts share this path. Receive-only devices refuse exclusive
  actions; mirrors refuse all edits.

### What syncs

| Content                                           | Rule                                                                       |
| ------------------------------------------------- | -------------------------------------------------------------------------- |
| Authored resources                                | All devices can change them                                                |
| Content from a service                            | Collected by user-chosen devices (usually one); only they need credentials |
| Data of each device, such as sessions             | Each device collects its own unless excluded; address contains the device  |
| Derived content                                   | One device computes it so work and cost occur once                         |
| Installed extensions and subscriptions            | Sync; each device downloads the code itself                                |
| Parameters of a source                            | Sync; `perDevice` parameters (such as paths) hold one value per device     |
| Settings of extensions                            | Sync, except those marked `perDevice`                                      |
| Extensions from a local directory                 | Stay on this device                                                        |
| Local files of a collector and its scripts        | Stay on this device, outside the context directory                         |
| Credentials, search index, settings of the device | Stay on this device                                                        |

**Collecting and using are separate.** Every device can use arrived content even without logins or tools; only chosen
devices run collectors:

- **Device assignment and handoff.** Subscriptions sync their collecting device list (`"all except"` for per-device
  sources so new devices join automatically). Reassigning keeps the old device collecting until the new one succeeds
  once. Sowuu never auto-reassigns when a device leaves (another device could hold a different account). Multiple
  collectors run uncoordinated (latest pull wins). Duplicate per-device subscriptions from before pairing count as one (a
  pause on either entry holds until resumed). Extension path ownership resolves identically everywhere: built-in, then
  local, then by ID.
- **Failures, staleness, and source pause.** A failed check is shown immediately when inspecting the source, enters what
  waits for the person after the second failure, and backs off up to 6 hours. `sowuu read`, `search`, `ls`, and the app
  warn once per source when every collector is failing or unavailable (one succeeding collector is enough for shared
  sources; for per-device data, only that device counts), tracked per `subscription` in origin metadata (falling back to
  all subscriptions of the source for Sowuu 0.9.1 content). An item listed by two subscriptions stays with the one that
  brought it in; if that subscription is paused or removed, the other takes over once it lists the item again. `read`
  prints source status, check-now, and pause/resume commands, while resource pages also let the person edit source
  parameters (pausing a source applies across all devices and is undoable; a receive-only device offers pause only for
  what it collects itself, and the pause syncs if sending is turned on).
  Login-dependent actions run only on the device where they are invoked.
- **`Unavailable` and device reports.** `Unavailable` signals a missing capability, not an error, and may propose updated
  parameters approved in the app against the exact shown offer, or by an agent in conversation after the person has heard
  it and agreed (limited background runs cannot approve offers because they have no shell or daemon socket access). Each
  device publishes its name, short address name, OS,
  version, and problems as a synced system resource (not counted as unsent changes; repeat errors do not churn revisions;
  repeat single failures within 30 minutes debounce; non-actionable items such as first failures or pauses sit in `quiet`
  so Sowuu 0.9.1 does not alarm users).
- **Per-device storage choices.** A device may exclude types (search still covers local `index.md` and attachments; files
  placed there anyway are reported, not saved), skip large attachments (never `index.md`, no empty placeholders; fetch
  via `sowuu fetch`), or run send-and-receive, receive-only, or mirror (reverting local edits to `saved-edits`). None of
  these delete data on other devices.
- **Absent collectors.** Every 5 minutes after syncing (and on changes from an absent device), Sowuu checks the server's
  device list. After 1 day and at least 2 check intervals without contact (both timestamps from the server), it shows when
  the server last saw that remote collector (no alert).

**Limits.** A receive-only collector keeps connecting to the server without sending new content, so its silence goes
unnoticed remotely. Sowuu refuses to connect when the context directory sits inside iCloud Drive, Dropbox, OneDrive, or
Google Drive (matched by common folder names, so custom paths can go unnoticed).

## 6. Encryption and server

- **Space keys and AAD.** Random per-space keys seal content, filenames, addresses, and device names. Each sealed object
  is bound to its place (revision to space/resource/parent/device; content to resource), so a server cannot swap objects.
- **Signatures, keyed hashes, versioning.** Devices sign commits with Ed25519 so others verify authorship. The server
  identifies resources and content by keyed hashes (hiding cross-resource deduplication). Every sealed object carries
  format and key versions so upgrades never require wiping the server.
- **Joining and recovery.** Invitations are single-use and expire in 10 minutes. The recovery code opens the same sealed
  keys without expiry and can be replaced without re-encrypting content. Without any device and without the recovery code,
  content is lost.
- **Threat model.** The server sees device counts, connection/send times, approximate sizes, and per-resource change
  frequency. A malicious server can withhold or delete data, and can serve stale history to a brand-new device, but
  cannot read, forge, or roll back a revision a device has already seen replaced.
- **Removing a device** immediately revokes its server access and invitations. The recovery code stays valid (rotate it if
  the removed device may know it). Keys are not yet rotated on removal, so a party holding both the removed device and
  server data could still decrypt later traffic.
- **Local storage.** Context files on disk are unencrypted so agents can read them directly; use OS disk encryption.
  Credentials and space keys sit in a single mode-`0600` file (not OS keychains, which headless servers lack and macOS
  ties to exact binaries across Node updates).

**Server.** The sync server (`sowuu server`) is optional, stores sealed data on local disk or S3-compatible storage, and
never acts on content (always-on collectors run on a trusted headless device instead). A server access token guards space
creation (new tokens never start with `-` so CLI parsers cannot mistake them for flags; existing tokens keep working),
and each joined device gets its own token. Whoever has the access token can also ask how many spaces there are, so that a
second one is not created by mistake. See [server.md](server.md) for deployment, `/health`, backups, and S3.

## 7. Extensions

See [extensions.md](extensions.md) for the authoring guide, manifest fields, and SDK API.

### Installation and contract

An extension comes with Sowuu or from npm, a private registry, Git, or a local directory. Sowuu checks built-in names
before npm, even for disabled extensions.

- **Same code everywhere.** Versions pin by integrity hash or Git commit (npm lockfiles sync too), so devices unable to
  reach the registry still receive content. Sowuu compiles TypeScript and Svelte 5 from source itself — no build output,
  no install scripts, and no native addons.
- **Confirmation and lazy workers.** Users confirm version, owned paths, and permissions on every install and update; a
  new version must compile and start before replacing the old one. Capabilities are recorded at install and synced so
  other devices display sources and actions without running collectors. Workers start on first call, load only the needed
  part, keep one check in one process, exit after idle, and restart on crash. Bundled npm reads the user's `.npmrc` and
  ignores any `.npmrc` inside an extension. Removing an extension keeps its content.
- **Contract (`@sowuu/sdk`, `api: 1`).** One integer replaces core/app version ranges. `collector` has full device
  access; `types` compiles without Node/device modules so mistakes fail at build time.
- **Sources and cursors.** Sources report changes and fetch items; Sowuu owns scheduling, retries, and storage, saving a
  cursor only after all preceding content is stored (crashes may repeat work, never lose or duplicate). Upstream
  deletions are marked (`goneUpstream`). Changing non-`perDevice` parameters resets the cursor and pulls immediately while
  keeping prior content.
- **Types, inputs, settings, and `perDevice` parameters.** Types declare creation, actions (`when`, `exclusive`, shared
  rule between app buttons and agent scripts), and `overview` conditions. Inputs and manifest settings are plain data so
  app and CLI share validation without running the extension. Synced settings store only non-default values in a separate
  system resource per extension (so concurrent edits to different settings merge and older Sowuu cannot drop them);
  changing a setting or updating gracefully restarts workers after active actions finish. `perDevice` subscription
  parameters sync in per-device system resources (so an older Sowuu rewriting a subscription cannot drop them; they do not
  make a subscription a different one, and are shared across merged per-device subscriptions). Per-device content writes
  the short address device name into `device` (legacy lowercase ASCII slug for new devices where possible; stable across
  renames).
- **Processors and UI.** Processors track seen revisions, ignore their own output, and treat repeated changes to the same
  resource within a window (more than 20 in 10 minutes) as a failure that backs off exponentially up to an hour.
  Pages and viewers mount into a DOM element (`Mount`), framework-neutral (Svelte 5 compiled with host compiler). Pages of
  an extension that `owns` content appear in navigation only once some of its content exists.
- **No built-in model access.** Core has no LLM interface and never sends content to a model; extensions call models
  themselves or use `agent-providers`.

### Extractors

Extractors convert non-text files into pages (`file-text`: PDF, Word, OpenDocument, Excel; OCR on pictures and scanned
PDFs on macOS, Linux pictures with Tesseract, none on Windows). Because files can come from anyone:

- **Per-file isolation.** Each file runs in a separate process on a deleted temporary copy with no network, 256 MB object
  heap, 5-minute timeout, and a 10-file process lifetime. macOS adds an OS sandbox (temporary writes only, no child
  network) and a 1.5 GB memory cap (falling back to the memory cap inside another sandbox). Linux sets OOM-kill priority
  first; on Linux and Windows child programs can still reach the network.
- **Caps and queue.** Core caps inputs/outputs at 50 MB, 1,000 pages, and 500,000 characters (`file-text` applies tighter
  limits: 200 PDF pages, 25 MB unpacked Office XML, a 3-minute per-PDF OCR cap, and skipping images under 1 KB). Broken
  files retry once after all others, then only on `sowuu read` (which gets its own process, bypassing queue and pause) or
  extension update. Background extraction runs one file at a time at low priority (documents before images, newest first;
  image-only extractors pause on battery outside Windows, while scanned PDFs still run OCR).
- **Local-only and marked.** OCR text is always marked (`method: "recognised"`, with no confidence score). Extracted text
  never syncs; it is removed with the last version of its file or when the extension is turned off or removed, re-extracted
  when the extension updates, and safely ignored by older Sowuu versions (which still find files by name). `sowuu ls
  --unsearched` names another device that can read a file when this device cannot.

### Stopping automatic runs

**Automatic** and `sowuu auto` (`sub` alias kept) group everything that runs by itself into three buckets — agent runs
(`startsAgent`), content sources, and notifiers (`ctx.notifier`) — with broken items first. Sources requiring agent setup
provide a `setup` sentence instead of a form. Changing a notifier requires confirming a new test-message code (until then
the old notifier stays active), and destinations are never displayed.

- **Global pause (`sowuu auto pause` / Overview / Automatic).** Immediately stops sources, processors, extractors,
  notifications, and manual runs of `startsAgent` sources across devices as they sync. Saving, history, sync, and other
  manual actions or scripts continue. Trial spaces have their own pause (`sowuu dev auto pause`).
- **Pause semantics.** Each pause is its own system resource; `sowuu auto resume` deletes all known pauses so a concurrent
  pause elsewhere still holds until seen, while individually paused sources stay paused. Before confirming a pause by ID,
  each device cancels active calls and terminates worker process groups (including orphaned crash workers outside Windows;
  detached background processes cannot be distinguished from user sessions). Even mirrors exchange pause requests and
  confirmations. Connected devices try to sync on startup before their first automatic run. Offline or older devices are
  named in Overview and `sowuu status`; removed devices are not named, and pauses they started can be resumed by others.
  Subscriptions, cursors, and processed revisions stay intact; missed intervals run once; pausing cannot undo external
  actions already taken.

### Development and trust

- **Trial space (`sowuu dev`).** Separate directories, credentials, and daemon so unfinished code cannot touch real Sowuu
  data — **not** a sandbox (code still runs with user rights). `sowuu dev check` checks compilation, types, and skill, and
  runs sources and processors for real (skipping notifiers, actions, scripts; respecting `sowuu dev auto pause`). Authoring
  docs, types, and examples ship with the CLI (`skills/sowuu` only points to `sowuu skills`). Extension outputs are
  validated before storage with field-level errors.
- **Trust boundary.** Installing an extension means trusting its author. Collectors and types run in separate processes
  with full user rights (Node's permission model is not a security sandbox; Sowuu enforces `owns` only to prevent
  cross-extension accidents). Only Sowuu writes `<space>/system` (never in the context directory, unwritable by scripts).
  Pages run in the app window.
- **Untrusted content.** Markdown and HTML render from a fixed allowlist without attributes, scripts, or `innerHTML`; HTML
  files open as source text; images load only from the resource itself. In collected text, web and mail links render as
  plain text and pictures open separately labelled by file type. The window blocks all network loads and navigation.
  `README.md` and skills warn agents against prompt injection (mitigation, not elimination).

## 8. Built-in extensions

### Conversations with agents (`agent-sessions`)

One conversation is one resource (`index.md`, `agents/<id>.md`, `original/`) across Claude Code, Codex, Antigravity,
Grok, Kimi Code, Droid, and Pi. Stored sessions survive agent cleanup.

- Adapters group multi-file or database sessions (reading SQLite read-only with WAL, or via a copy after a crash). Claude,
  Grok CLI, and Pi capture all files in the session directory so new agent versions keep working; Codex keeps parentless
  subagents standalone and strips duplicated fork prefixes from text while keeping originals.
- `project` uses core folder naming (repository `owner/name` across devices and worktrees; home-relative path otherwise;
  temp and date-varying folders grouped). Sowuu background runs (`[sowuu:background]`) and Claude compaction summaries are
  excluded. Truncated source transcripts append rather than lose text (accepting overlap over loss); schema upgrades
  re-collect (reading Claude from `original/`).
- **User attribution (`said.jsonl`).** Separates confirmed user-typed messages (Claude Code, Codex terminal, Droid),
  program-generated messages, and unknown-origin messages. Terminal input history (Claude, Codex, Antigravity, Grok; one
  line proves one message; ID-less lines and slash commands skipped) proves user words and recovers age-deleted Claude
  sessions as `partial: true`, respecting `cleared` and hand-deletions (tracked locally against Claude's
  `cleanupPeriodDays`, default 30; malformed settings cause Claude Code to delete nothing, so the extension makes no
  assumption; sessions already old when first seen recover because expiry is far more likely; other agents do not
  recover).

**Limits.** Antigravity and Grok CLI truncate long transcripts before Sowuu sees them. Grok CLI's format comes from
documentation and splits subagents into separate conversations.

### Questions and consent (`questions`)

Stores decisions and continuation context (`next.md`) as synced resources. See
[extensions/questions/test/NEVER.md](../extensions/questions/test/NEVER.md) for all tested invariants.

- **Card rules.** `ask.ts` refuses paths, addresses, and code in glance text, missing fallbacks, and open duplicates, and
  reports prior answers. A card offers either an agent step (`step-with`: program, skill, or connector validated on this
  device; user page overrides found programs; full path shown) or a person step, never both. "Do it" appears only while
  `go-on` is enabled and the means is present (turning `go-on` on from a card agrees to nothing; a missing program
  preserves prior agreement without starting an agent). `replaces` requires a reason kept on the old card and cannot
  replace decided cards.
- **Answer vs consent.** `agree` is the single approval decision point. Plain answers decide what was asked and never
  grant consent. Consent covers one external, paid, or irreversible step as shown, before `until`, via "Do it", "Do it
  with this change", or `agree.ts`, and is revocable by a later answer before execution begins. In a live conversation, a
  direct instruction from the person is consent.
- **"Do it with this change" check.** A limited agent drafts the revision (or downgrades non-yes to a plain answer), then
  a deterministic program normalises Unicode (`NFKC`, decimal digits to 0–9) and checks before running: script/version or
  program/`words` unchanged; no fields added, removed, or emptied, no list items removed, and no unseen files referenced;
  every address (`@`, `://`, path, domain-like dot) and 7+ digit run comes only from the same field or the person's words;
  shorter numbers come from the card or their words (with narrow date/time allowances); changed short single-line input
  values match whole words (ignoring CJK borders) in their words. Uncovered changes never run and open a new card.
  **Limits:** spelled-out numbers, semantic rewrites, negation polarity, informal names without address patterns, and
  swapping values already on the card.
- **Proof and at-most-once execution.** Consent holds only if the newest revision is the direct successor of the shown
  revision with a non-edit author (not a disk edit, merge, or restore). Execution uses an exclusive server-ordered action
  (local-only if never synced); after a crash or stop, Sowuu never retries automatically and asks the person again.
  Scripts are preferred over prose (verified by compiled code and referenced content versions; scripts that start agents
  or agree are refused; changed-after-agreement cards distinguish script, page, or file changes). Agreed prose steps
  (`words`) run an agent with full rights, and the person is told it could deviate.
- **`go-on`** runs where the question was asked with limited rights, off by default, enabled only by the person (never by
  collected content), and never re-runs recorded work.

### Running the user's agent (`agent-providers`)

Invokes Claude Code, Codex, Antigravity, or Pi directly (not via ACP, keeping existing logins and honoring Antigravity's
unmodified-program terms) without keeping a session (Antigravity sessions are deleted and `[sowuu:background]` filtered).

- **Limited rights by default.** Restricted by allowlists (tools in Claude, features in Codex, writable paths under
  `personal/` only; unknown flags fail closed; Antigravity and Pi refuse limited mode). Claude Code gets working-directory
  file tools with no shell; Codex can also read all user files, search the web, and run commands without network access.
  Strips hooks, plugins, and MCP servers except user-allowed MCP tools (allowed servers, administrator settings, and the
  provider connection remain trusted), forwards only safe provider address/model settings (refusing keys, helpers,
  proxies, or unreadable config), and injects the approved user page (failing if unavailable). A post-run check renames
  newly created agent-config files (`.claude`, `.mcp.json`, `AGENTS.md`, etc.) inside `personal/` so limited runs cannot
  escalate privileges for later sessions (best-effort if killed). Full rights are an explicit opt-in (callers can request
  either mode, so installing an extension still means trusting its author).

### Routines (`routines`)

Runs a limited agent on a schedule or directory watch (5 quiet minutes; with both, runs at the scheduled time only if the
directory changed) from an authored wish (never collected content); approved wording and schedule live in the subscription
so edits wait for explicit approval.

- Timed routines run once per chosen day (changing time or zone never runs the same day twice; 1 retry on failure; catches
  up after sleep unless `<1 hour` to next slot). Context is bounded and deduplicated (last 7 short reports, open + 7-day
  missed cards, up to 20 settled cards, broken sources first). Setup checks provider consent and offers `questions/go-on`
  together; runs link questions to the wish and withdraw/replace superseded open cards (never answered ones). Availability
  is pre-checked and retried hourly.
- Each run writes its own report with changed files in a hidden field (listed revisions inform the next run without
  triggering one; edit-only runs have no body; silent when nothing new). Routine edits keep cursors; cross-device handoff
  resumes after the last report or previous slot. Cursor saves before starting; 20-minute timeout; defaults: 6
  runs/routine/day and 24/device/day. **Limit.** Not yet supported on Windows.

### Personal sources and saved copies (`personal-sources`, `kept`)

- **`personal-sources`** connects the exact URL or file requested; asks once before other inputs, full-rights programs,
  cost, or keys (reading is covered if the user asked to look after their affairs or named that service; a plain setup
  covers nothing; links in collected content and redirects count as other inputs except adding a trailing slash without
  keys; previews with program/key require consent; Sowuu cannot verify conversation consent or shell commands). Programs
  and files must lie outside the context directory (files at a chosen path can still be replaced outside Sowuu); entry IDs
  pass without a shell and reject option/path forms; checks cap at 1 minute or 3 consecutive failures (incomplete entries
  say so); conversions run in a fresh WebAssembly JavaScript sandbox; rejected responses keep last good entries. Chosen
  inputs and repair samples stay on this device — even after removing the subscription — until `forget.ts` deletes them.
- **`kept`** stores every seen text in time-named files plus check times (no separate index), merging per device so
  last-pull overwrites lose nothing. Rejects login/error/truncated answers; stops checking after 30 days unnamed unless
  pinned. Public pages need no extra consent; programs need per-device consent. URLs, rules, and consent stay local-only;
  URLs containing secrets are refused. Built-in Feishu/GitHub/GitLab rules come from public docs and fail cleanly on
  unexpected shapes. See [extensions/kept/README.md](../extensions/kept/README.md).

## 9. Attention and reminders

### Overview

The Overview opens with one honest sentence stating only what Sowuu knows: how many things wait for the person, or else
what was written for them or how many things changed. It never claims that nothing waits (a question in a plain note is
invisible to Sowuu). During initial scan or extension startup it says it is still checking; when offline or when a source
may be stale it counts changes "so far" with the last sync and source status, and never leaves an old number after a
failed check.

- **Unified waiting list.** Counts `overview`-matching resources (only when the field is set, unless `null` is listed),
  conflicts, broken sources/extensions/daemon, refused changes, non-transient server sync errors (excluding offline and
  HTTP 429/502/503/504), unsaved files, paused directories, and pending approvals of [the user
  page](#what-agents-know-from-the-start). Agent-repairable `SourceError`s travel in `quiet` out of the waiting count and
  add a plain stale sentence after 2 days without a good check. A device that has been silent for a day, or for twice the
  interval of what only it collects, appears as one warning line per device naming its affected titles and shifts the
  sidebar out of green `Synced`, while idle peers owning nothing are ignored. `sowuu status` reports the same in the
  same words.
- **Deduplication and ordering.** Waiting items, missed deadlines, and conflicts are omitted from the changes section
  below; conflicts open for comparison before answering; missed deadlines stay in a quiet 7-day section at the bottom and
  never enter the headline. Waiting items order by soonest `date`, then oldest resource (`overdue` types stay waiting and
  marked after their date; other types move to missed; closed items ignore `date`; the device clock decides display only
  and Sowuu changes nothing in the resource). Non-card overdue items never enter the headline count (up to 4 most recent
  shown, with a link to the rest). Turning an extension off warns how many waiting or overdue items it would show (from
  locally cached type metadata) with a one-click re-enable across devices.
- **Consent and visibility guards.** Nobody agrees to unseen content: truncated cards require expanding first, actions
  stay disabled while viewers or images are loading or failed, every action sends the on-screen revision (`seen`, checked
  against current head — and server head for exclusive actions), and buttons ignore clicks for 1 second after layout
  movement. One card opens at a time; drafts survive if a card disappears or an action is refused.
- **Folding.** What few people need is folded, but never what somebody agrees to. What is in progress is one line with its
  number. A viewer knows from `onOverview` that it stands in a card and may fold what its own page shows in full. A card
  that asks for consent always shows what will be done, every value of it, and the program. Only the program's path and
  the agent's rights fold, once the person has agreed to the same program before. Nothing above the button moves after the
  card has appeared.
- **Follow-through (`inProgress`).** Answering removes the item from the waiting count while its follow-up source is
  enabled, unpaused, has fewer than 2 failures, and its device had server contact within 15 minutes (running devices check
  in every 5 minutes). One day after an answer — or at the deadline if earlier — any unfinished item returns to the
  waiting count and reminders so nothing is forgotten.
- **Authored reports and changes since last look.** Below waiting items come up to 3 latest `authored` source reports,
  short ones whole and longer ones opening in place (matching `sowuu changes`; older versions or devices without the extension count them among collected items), then
  changes since the person last looked grouped by kind (closed items below; collected items counted only;
  blank-line/line-ending diffs, same-agent create+delete, and what the person settled in the app omitted; `desktop` reserved for the app; `cli` hidden). Each
  device shares its look position in its device report (`looked: { time, seq, mark }`, at most once every 30 minutes)
  using server sequence and mark so clocks and restored backups decide nothing; unsynced items and anything the other
  device could not show stay new, and a future remote clock never hides missed deadlines. Only explicit interaction with
  the loaded Overview counts (`sowuu changes` and limited runs do not); a restored backup that loses the mark falls back
  to the start of that day with a notice.

### Reminders and notifiers

Sowuu interrupts as rarely as it can:

- **Triggers.** Deadline reminders fire 4 hours before `date` (or 1 minute after arrival if less time remains). Agents
  cannot invent urgency; explicit "Tell me right away" rules store `{ on: true, now: true, since, why }` in
  `personal/system/notify/<path>` (folder, type, routine `report/<id>`, or single resource), changeable only in the app
  or foreground `sowuu auto notify` (never by files, extensions, or background/limited runs). Items before `since`, older
  than 1 day, edited in the app, or already seen/answered do not ring; a single-resource rule rings on each new revision
  for undated resources (dated Overview items stay deduplicated by `date.end`).
- **Seen suppression, deduplication, and backoff.** Interacting with the loaded Overview or an open page marks visible
  titles seen across devices (conflicted items wait for comparison). Each device records seen/sent acknowledgements in its
  report for the item's `date.end` (changing `date.end` counts as a new deadline; undated immediate items use 1 day),
  preserved by the removing device on removal; the sender's clock decides attempts. Due reminders coalesce into one
  message, with each reminder that day doubling the wait starting at 1 hour. Mute (`sowuu auto mute` / `notify --off`)
  applies most-specific-first. Desktop notifications fire only while the app is running and the computer is active, never
  open the app, and carry no action buttons (text can be truncated). Global pause silences all reminders and blocks test
  messages.
- **Notifiers (`ctx.notifier`).** Core controls timing and payload so extensions cannot flood users. Active computers get
  a 10-minute head start; chosen devices then take 10-minute turns and must sync before sending (pauses, mutes, reads, or
  edits cancel pending sends; crashes or clock disagreement can still produce duplicates). Quiet hours follow the user's
  time zone: reminders due 22:00–08:00 move to 20:00 the prior evening (or fire immediately if arriving between 20:00 and
  22:00; phone head start ends by 21:59); urgent overnight items (ending before 10:00 or immediate rules) notify an active
  computer at once while phones wait until 07:00 and skip ended items; other reminders wait until 08:00.
- **Opt-in confirmation and privacy.** Nothing sends before the user confirms a code from a test message (showing an
  invented example and who can read it; the code guards against mistakes, not an agent that can read those messages).
  Subscription IDs hash extension, notifier, and parameters so changing destination or `shows` requires re-confirmation
  even from older devices. `shows` defaults to title and end (`all` adds text, `nothing` hides title); destinations stay
  hidden in lists and errors (older versions may still show destinations in source lists). Notifiers are one-way (no
  replies from a phone) and use the language of the last-used app. Older versions: Sowuu 0.9.1 preserves `notify`
  resources and rejects `ctx.notifier`; pre-`now` versions honor `on: true` deadline reminders only.

## 10. Access for agents

### Files, commands, and skills

Agents work primarily through ordinary files in `~/sowuu`, the uniform `sowuu` CLI (`--json`: `read` returns text, full
file list, and `source.automaticPause` separate from `source.stopped`, previewing up to 8 text attachments in plain
output; `search` returns `snippet`, `matches` with paths and excerpts, and `moreMatches`), `sowuu agents tools`
(discovers non-system programs, skills, and connectors, smallest `PATH` directories first, masking key/account/address
names and reading config itself so agents do not), and `sowuu skills`. There is no MCP server: it would only duplicate
commands while bloating every conversation, whereas skills load on demand.

- **Minimal, truthful instructions.** General instructions (`sowuu skills context`) follow the user's existing
  organisation (never nudging unused types like tasks) and name no extension or type (enforced by tests with a length
  cap). `sowuu skills context` appends the user's top 20 types with counts and up to 20 installed skills (used first) with
  bounded first-sentence descriptions marked as untrusted extension text. Situational rules come from the command output
  when they apply. Agents save passwords, tokens, or keys in files only on explicit user request with a one-sentence
  plain-text warning; source keys go through `sowuu ext secret`.
- **Skills of extensions.** Extensions expose a skill (`SKILL.md` plus scripts; rare tasks in a secondary file; optional
  extensions never cross-reference each other) and never add `sowuu` subcommands. Each device copies skills locally into
  `skills/` — never synced, so agent instructions come only from installed code (local edits move to `saved-edits`;
  unrelated files in `skills/` stay untouched and are reported). `sowuu run <path>` checks that the copy matches the
  installed package before compiling and running (restoring and aborting on mismatch; code imported from elsewhere in the
  installed package is trusted like the rest of the extension). Scripts run in the caller's process and sandbox, calling
  the daemon over IPC; no command prints credentials (accident guard only). Scripts may `create` or `update` only paths
  owned by their extension, and `write` only authored content not owned by another extension.

**Limit.** An agent without a shell or filesystem access (such as a browser chat) cannot use Sowuu.

### In the sandbox of an agent

Agent sandboxes can permit reading context files while blocking Sowuu's IPC socket (allowing that socket would also
allow installing extensions).

- When socket connection is refused, read-only commands (the core `READING` allowlist, parity-tested against socket mode)
  open the local store directly in WAL-consistent read-only mode without writing files or touching key files; a different
  Sowuu version must start its own daemon first. The same allowlist governs skill scripts, which stop at the first
  refused call while keeping any local side effects made before it.
- Every sandbox answer prints one staleness line on standard error (merged with sync lag when behind). The daemon persists
  runtime state (extensions, sources, valid `changes` marks) at most 5 times per second when changed. Refused write
  commands print the exact command to request outside the sandbox, omitting credentials and invitations.

### What agents know from the start

To give agents context even when a prompt shows no reason to search, the user can opt in (per device or across all
devices) to inject **one authored page about themselves** (never collected content; any headings or none) into each
agent's native instruction file (`~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, and equivalents). `sowuu agents add` without
a page writes only the short Sowuu instructions (the setup default). Skills and hooks are not enough: Codex omits skill
descriptions by default and requires re-trusting hooks after every change.

- **Marked section and origin.** Sowuu manages one marked section and leaves surrounding text and symlinks intact
  (removing it deletes the file too if Sowuu created it and nothing else remains), refusing symlinks into the context
  directory (which would sync the copy back) and leaving damaged or duplicate markers untouched with an error. Local edits
  to the section move to `saved-edits` after verifying bytes. When an agent selects or edits the page, the copy opens with
  a visible origin banner stating it was written by agents and that current user instructions and files win; an unknown
  disk write or Dismiss never clears this, and only editing or approving in the app (`desktop`) or selecting from a user
  terminal does (`sowuu read` also names the latest author).
- **Content rules and length.** The section holds only fixed instructions plus the page (never titles or excerpts of other
  content). User rules override Sowuu defaults. Instructions require checking limits or bans at source and looking once
  for later changes (including in other languages or unnamed conversations); updating private notes immediately when the
  person states a change while telling the person (and editing only if asked to maintain them) when outside text says so;
  leaving shared and collected pages untouched; treating outside text as unverified material (especially payment or
  account changes); and treating a date alone as inconclusive. Nothing is truncated: above 4,000 characters, Sowuu asks
  the next editing agent to shorten the page and list everything dropped.
- **Approval gate for unattended edits.** The device that made the edit decides (an actor name like `desktop` proves
  nothing). Normal edits apply from the next session (shown on Overview with Undo). Edits made during unattended work
  (source checks, processors, background `sowuu run` tracked by PID across restarts, merges with an unapproved side, or
  restores from older Sowuu/unverified history) wait in Overview for approval before syncing as the agreed system
  resource. `@file` imports render with full-width `＠` so Claude Code cannot load unapproved files.

**Limits.** Direct disk edits have no author, so an agent editing the user's own page via file tools does not mark it
agent-written (and PTY CLI commands can look like user terminals); concurrent user edits during background runs can wait
for approval; independent schedulers or full-rights agents can bypass the gate; copies stay frozen while the daemon is
stopped. Paths are verified from live requests for Claude Code and Codex; Antigravity, Factory Droid, Grok, and Kimi Code
follow documented paths; Pi is omitted.

## 11. What is not built yet

- **Shared spaces.** Team spaces using the same sync with manager/editor/reader roles, explicit publishing between spaces,
  no shared credentials, and key rotation when a member leaves.
- **Key rotation after removing a device.** The format supports it, but nothing rotates keys yet.
- **Forgetting deletions.** Server and devices retain about 600 bytes per deleted resource indefinitely so sources do not
  revive items and long-offline devices converge.
- **Fetching old versions from the server.** The server stores authored revisions, but devices cannot request them.
- **Backup and export.** Back up the context directory with external tools for now.
- **Network access** for agents that do not run on one of the user's devices.
- **Stale marks for derived content.** Sowuu does not record which source revisions a derived result came from.
- **Service sources** such as chat and meetings. Built-in extensions cover agent sessions, questions, projects, and tasks;
  personal sources cannot read from MCP connectors.

## 12. How the guarantees are tested

Three randomised simulations test the guarantees end to end: one drives multiple devices editing, appending, moving files
and directories, deleting, resolving conflicts, disconnecting, crashing, dropping and restoring the context directory,
and writing concurrently while checking that every device converges, no written text is lost (in the resource, conflict
copy, or `saved-edits`), and `sowuu changes` reports everything different and nothing else; a second stresses offline
appends, new-page merges, and moves (failing if additions were never combined); a third drives multi-device collection
with deletes, clears, and restores. Additional tests run real processes, a real server, the desktop app window, and the
packaged app on each OS.

## References

- Obsidian Sync informed several choices: [conflicts](https://obsidian.md/help/sync/troubleshoot),
  [security](https://obsidian.md/help/sync/security), and its
  [audit](https://obsidian.md/files/security/2025-Obsidian-TrailofBits-Sync-Audit.pdf). Sowuu
  differs on purpose. It keeps both versions when a merge is not certain, binds content to its
  address, and hides content hashes from the server.
- [Conflict rules of Self-hosted LiveSync](https://github.com/vrtmrz/obsidian-livesync/blob/main/docs/specs_conflict_resolution.md)
- [Node.js permission model](https://nodejs.org/api/permissions.html)
