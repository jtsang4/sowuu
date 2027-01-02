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

A resource is a directory with an `index.md`, such as `~/sowuu/personal/note/k3f9x2`, so attachments can be added
without changing its address. Address and type follow from the path and are never repeated inside `index.md`. Because
the context directory can live elsewhere on another device, stored references use `sowuu://personal/note/k3f9x2`, while
commands accept and print paths (an address, a directory, its `index.md`, or a short path such as `note/plan`). Inside
`personal`, short paths stay relative even when absent so repeating `sowuu rm note/plan` never hits another page;
missing targets list similar paths and do nothing. Commands that take a type (`sowuu ls`) treat bare names as types and
require `./` for a directory.

```text
~/sowuu/
  README.md                         explains the directory to agents
  AGENTS.md, CLAUDE.md              your own, optional; stay on this device
  skills/                           generated: extension instructions and scripts
    <extension>/
      SKILL.md
      scripts/<name>.ts
  personal/                         space
    <type>/                         type
      LIST.md                       generated: title, date, status, gone-at-source mark
      k3f9x2/
        index.md                    YAML frontmatter and Markdown body
        notes/2026-12-27T101500-3fa9.md
    agent-session/codex/laptop/019e413c-…/
      index.md
      said.jsonl                    passages written by the user (source-attributed only)
      original/session.jsonl.zst    raw data from the source (excluded from search)
```

- Setup requires a new or empty context directory. Loose files outside resources are reported by directory;
  `sowuu scan --create-index <dir>` (or the app) turns a folder into a resource by adding `index.md`.
- App-created resources name their folder from the title and keep that address if the title changes. Extension-created
  resources use random IDs so offline devices do not collide, duplicate titles work, and older devices can read them.
- `LIST.md` in each type directory links to each `index.md`, holds no summary so it needs no model, and is regenerated
  whenever altered externally.
- Upstream deletions sync in origin metadata (`goneUpstream`), shown as `gone at its source` without altering extension
  metadata.
- Cross-resource `sowuu://` references are tracked in a backlink index with no symlinks and survive deletion so
  restoring the target reconnects them. Intra-resource Markdown links resolve dynamically from text and files.

Below the space, names may use any script, capitals, and spaces. Addresses and in-resource paths use Unicode NFC,
preserve case, and enforce cross-platform rules (macOS, Linux, Windows) and length caps on write, not download; unsaved
files are reported (`packages/core/src/names.ts`). Only root `README.md` (updated on upgrade only when still
byte-identical to a copy Sowuu wrote), `AGENTS.md`, and `CLAUDE.md` are left alone; no space may be named `skills`.
Hidden and temporary files are ignored silently.

Case-folding is checked against the actual directory at each level: a colliding incoming folder stays readable in the
store until the local one is renamed, a case-only rename counts as deleted only once the new name is saved or the old
folder is empty, and legacy lowercase ASCII addresses stay unchanged if capitalised on a case-insensitive disk so older
devices stay compatible.

**Limit.** A resource cannot live inside another resource. If two offline devices create a nested pair, both sync, the
disk holds only the first, and the second is reported while staying readable and searchable.

### Who may change what

| Kind     | Written by                  | When someone edits the files directly                                  |
| -------- | --------------------------- | ---------------------------------------------------------------------- |
| Authored | The user and their agents   | The edit becomes a new revision                                        |
| Synced   | The extension that pulls it | The original comes back; the edit moves to `saved-edits` with a notice |
| Derived  | The extension that made it  | The same as for synced content                                         |
| System   | Sowuu                       | Not possible; system resources never appear in the context directory   |

Remarks about synced content belong in an authored note referring to it. System resources hold the extension list,
settings, subscriptions, per-device parameters, automatic-run pauses, notification rules, device reports, and the
approved agent user-page. Keeping them out of the context directory ensures a file-editing agent cannot install code or
alter system rules across devices.

**Limit.** Direct disk edits record the device, not the agent. Commands and scripts record the actor.

### History, undo, and changes

Every change is a full-snapshot revision, and restoring creates a new revision. Authored resources keep all revisions;
synced and derived resources keep only the current version because their source holds the rest.

- **File-level history and restore.** `sowuu history`, `read`, `diff`, and `restore` accept a single file inside a
  resource. A file's history follows unambiguous moves back under its old name. Restoring writes to its current (or
  pre-deletion) name, leaves other files and conflicts alone, refuses taken names, fetches missing chunks, and checks
  `--if-current` after recording disk edits and downloads. Synced and derived content can be read and compared by file,
  not restored.
- **Undo (`sowuu undo`).** Reverses a revision or time/mark range (`--since`, `--until`, `--except`) under later edits
  via three-way merge with clashes kept as ordinary conflict copies; `--dry-run` works in read-only sandboxes. Each
  page commits independently so retries are safe, pages missing history are named and skipped, and the output prints the
  command that reverses the undo.
- **What is different (`sowuu changes`).** Compares two states of this device rather than listing events, so repeated
  saves appear once and reverted edits only count. Callers pass a calendar day or a stateless mark (`changes` refuses
  marks from another device, from before a restored backup, or for a different path). Without a path it round-robins
  top-level folders so bulk collections do not hide small ones; below a path it paginates from one snapshot without
  dropping items silently. Content arriving during a device's first sync is dated to when it was written (clamped to
  now) so day-based `changes`, Overview, and immediate reminders do not announce old history as today's news, while
  changes newer than another device's last Overview visit stay visible and mark-based `changes` still names everything
  that arrived after the mark. Synced updates that change only Sowuu's own `said.jsonl` keep history but create no new
  move, so Overview, `changes`, reminders, processors, and routines stay quiet. Diffs and changed-file indexes are
  bounded and built lazily (`packages/core/src/history.ts`).

**Limits.** History belongs to each device: sync sends one coalesced change on top of the server revision, so new
devices start without old versions, and move-plus-edit or intermediate remote authors collapse between syncs. Recent
disk edits appear in `changes` once scanned; day-based starts depend on this device's clock.

### Deleting

A deletion is a revision too. For collected content it also governs whether the source may bring the item back:

| What the user does                  | What the source may do                                                        |
| ----------------------------------- | ----------------------------------------------------------------------------- |
| Deletes one item                    | Nothing; news of the item does not bring it back                              |
| Clears all that a source brought in | Bring back what it still has as soon as a device collects it again            |
| Wants a deleted item back           | The same, unless its last version is still on this device and returns at once |
| Writes something at its address     | Nothing; what the user wrote is no longer source content                      |

- Deletion revisions carry optional `mayReturn`, `wanted`, and deleted-content hash (so an offline device does not
  restore a stale version unless asked twice); older versions preserve them without reviving anything.
- Clearing leaves prior single deletions and non-source content alone, previews counts and active collectors, and
  applies only to what this device knows. Any deleted resource can be wanted back across devices, and collecting devices
  reset their cursor whenever an item may return so Sowuu fetches only what is missing.
- Settings sync before content, so removing a subscription together with its content reaches collectors before the
  deletions and prevents re-pulling.
- Deleted titles are kept locally per device (new devices see addresses only). Space reclamation runs within a day or
  after bulk deletions sync, rebuilding the search index so deleted text leaves it.

**Limits.** Two subscriptions to the same source share its content and can only be cleared by type or directory. Content
already gone at its source cannot return after clearing. Sowuu 0.6.1 and earlier ignore `mayReturn` and `wanted`, so a
single delete and a clear at the same time can revive an item there: update all devices first.

### Finding content and working at scale

Sources bring in thousands of resources, so search, listing, and bulk actions follow one set of rules:

- **Word matching and ranking.** Search folds accents and common Latin/Cyrillic equivalents while keeping CJK, Korean,
  Russian `й`, and Japanese dakuten distinct, and treats NFC and NFD as equal. Whole words match, and longer words also
  match close forms ranked after exact hits; 4+-digit numbers match across valid 3-digit grouping separators (`,`, `.`,
  spaces, narrow spaces, apostrophes) in both directions ranked after exact hits (matching both European grouping and
  decimals for forms like `1.790`), while codes, dates, phone numbers, versions, links, filenames, and ALL-CAPS tokens
  stay exact. Resources
  matching every query word exactly (titles first) rank ahead of partial or close-form hits; close-form and
  conflict-copy lines are marked.
- **What search reads.** Collection and folder names, filename stems (exact filenames when the query has a dot),
  Markdown, SVG, UTF-8/UTF-16 text, decoded mail, calendar/contact text, non-technical frontmatter fields, and extractor
  output (OCR marked with page). `original/` is excluded. Byte caps keep indexing bounded (`packages/core/src/search.ts`),
  `sowuu ls --unsearched` lists skipped or partial files, and sparse searches mention only actionable unsearched files.
- **Search by link, address, or folder.** Matches exact references one hop away only (never guessed from similar words);
  a saved copy and its `url` field count as one thing, and an unmatched link falls back to text search. Answers lead
  with user-written passages (`said.jsonl`, writable only by source code, unattributed messages separated), capped with
  a truncation warning whenever older passages are dropped because a ban or decision may be omitted.
- **Lists, dates, and bulk actions.** Lists, searches, counts, and selections share one filter model (type/path, words,
  whole-day local periods matching displayed dates, and field values). Types may declare `filters`, `groupBy`, and
  `date`/`overdue` (sorting open items first — overdue, upcoming, undated, then past — and what the type's `overdue` or
  `open` calls closed after them; Overview and multi-type lists sort by last change; `LIST.md` omits
  `overdue`). Multi-address delete and restore run in small batches so other requests stay responsive. `sowuu storage`
  reports local and server space.

**Sync is not a backup.** Deletions sync; history stays only on devices that saw the content.

### Times without a time zone

Floating timestamps (`2027-01-31T18:00`) mean local time where the user is, not UTC on a headless server.

- The device where the user last used the app records its IANA time zone (and language) in its device report, plus the
  active `clockZone` so peers can name it beside a time. Other devices apply that zone via `TZ` to the daemon,
  extensions, commands, and scripts.
- **No clocks decide.** Each change increments a monotonic sequence number (offline ties break alphabetically by zone
  name; unknown zones on older Node.js keep the last known zone). Explicit offsets (`2027-01-31T18:00+01:00`) stay the
  same instant everywhere; without an app device, each device uses its own clock.

**Limits.** Travelling moves floating times once the user opens the app in the new zone (right for "call before 18:00",
wrong for a home train). Calendar dates without a time (`2027-03-05`, `2027-03`, `"2027"`) stay on that date in every
zone.

## 4. Devices and the background process

Files change while Sowuu is not looking. To interpret what it finds, each device records for each resource which
revision its files came from, the hash of each file, which files it skipped, and any unfinished write or upload.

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

- **Never overwrite unsaved work.** Sowuu waits until a file is quiet before reading it, runs a full scan every 5
  minutes, marks a new version as unwritten in the same step that makes it current, and tracks each file before and
  after writing so interrupted writes never turn old files into edits. **Sowuu replaces or deletes a file only when its
  content is in the history**, re-scanning and re-checking right before replacement. Unsaveable edits (on a mirror or
  synced content) move to `saved-edits` in Sowuu's own directory with a notice.
- **Containment and safety guards.** Problems stay isolated to one resource and retry until resolved. Symbolic links are
  never followed and nothing outside the context directory is read, sent, or modified. Replacing a missing context
  directory creates a new ID so a returning disk pauses instead of treating stale files as edits. If more than 10
  resources and more than a fifth of all resources disappear or empty to zero bytes at once, or the root directory
  vanishes, Sowuu records no deletions and asks first. On a full disk, the daemon stays running, reports unsaved files
  (`sowuu scan` and `sowuu sync` exit non-zero, as on unreadable files), shares `diskFull` with peers if it can, and
  recovers once space returns.
- **Local search index.** Search tables stay compatible with older Sowuu versions; after an update, gaps fill lazily
  while searches warn that results may be incomplete.
- **One daemon, bundled runtime, and service.** A single daemon works on the files and keeps running after the app
  closes. The app bundles the CLI and runtime so no Node.js is needed and links `sowuu` into `PATH` without replacing a
  working `sowuu` (touching a shell profile only when no writable `PATH` directory fits). `sowuu service install` (and
  the app toggle) registers with systemd, launchd, or Task Scheduler; `sowuu daemon restart` updates the service file to
  the current binary. On macOS and Linux, a daemon started outside a terminal loads the interactive login shell once (in
  memory only, 10-second timeout, deadlock-guarded, preserving `SOWUU_HOME`, proxy variables only with
  `NODE_USE_ENV_PROXY=1`); a terminal-started daemon keeps that terminal's environment until restarted. Extensions,
  scripts, and child processes get Sowuu's own binary first in `PATH`.
- **Updates (`sowuu update`).** Updates via the package manager that installed the running copy (`npm`, `pnpm`, or
  `bun`), refusing app bundles, temporary caches, project installs, newer Node.js requirements, and accidental
  downgrades from pre-releases. It restarts the daemon cleanly and never updates automatically.

**Limits.** Very long `SOWUU_HOME` paths place the IPC socket in the system temporary directory (if cleaned, restart the
daemon). A tiny window remains between the last file check and replacement that ordinary filesystems cannot close.

## 5. Sync

### Commit and receive

Each space runs one sync loop, starting after the first disk scan so offline edits and deletions record before remote
changes arrive. Local changes coalesce briefly before syncing. In a multi-device space, when not syncing, `sowuu
search`, `read`, `ls`, and `changes` print one staleness line on standard error if offline for over 1 minute since the
last completed sync or unsynced for over 6 minutes. Direct file reads carry no such notice.

One commit is one complete change of one resource:

- **Send:** upload encrypted content in 4 MiB chunks, then commit naming its parent server revision. The server accepts
  only if that parent is still latest; otherwise the device pulls, merges, and retries. Fixed revision IDs make retries
  idempotent.
- **Receive:** ask for changes after the last cursor, naming the newest known sequence number and server mark (a
  mismatch signals a server restored from backup, triggering a full compare and resend). The server also reports how
  many latest commits remain after the page (omitted by older servers), so `sowuu join` and the Welcome page show
  truthful progress without guessing totals. The live event stream only wakes the loop so missed events lose nothing.
  Clients verify signature, address, and hashes, writing attachments before `index.md`.
- **Isolation:** a damaged, unverifiable, or superseded revision is refused and retried later without holding up other
  resources. If an attachment is missing or damaged on the server, the rest of the resource still syncs and the
  attachment is reported.

### Different versions

A device encountering an unknown format leaves only that resource alone, lists waiting counts by reason, asks for an
update, retries on startup, and merges local edits once updated.

- **Optional fields** on revisions, origins, and files are preserved by older devices; on merge, the changed side wins.
  File identity depends on name, hash, and extra fields regardless of chunking.
- **Format gate (`minFormat`).** Raise `minFormat` in the sealed revision (checked before parsing) when older devices
  must not carry fields along. Addresses outside legacy lowercase ASCII require format 2 (including deletes and
  restores), locking older readers out of that local database; once a space has such a page, `sowuu status`, Overview,
  and Sync settings quietly name any active peer whose report predates format 2.
- **Protocol and health.** Incompatible server changes raise the protocol version announced at `/v1`; without a common
  protocol, sync refuses data requests, marks the space offline naming which side must update, and retries `/v1` with
  backoff. `/health` is for operators only; devices check protocol, never server version.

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
| Ran the same exclusive action                              | The first one; the other device re-runs and may refuse                 |

- **Authored merges.** Unambiguous single-file moves (`index.md` never moves) carry edits to the new path; ambiguous
  moves leave edits at the old path with a notice. Line additions combine only when base lines stay in order without
  Markdown structures capturing the other side's lines (files over 4 MiB keep both), always with a notice because
  distinct additions can still contradict each other. Two first writes combine only when sharing complete opening lines
  (for newly created resources, only a single `index.md` with identical frontmatter when the offline device proves it
  started from nothing after a sync). A device whose deleted file or resource returns sees a notice (`delete-undone`
  appears on Overview beside conflicts with `Show` and `Dismiss`).
- **Conflict copies.** Server content stays in place; the other side goes into `conflicts/<device>-<prefix>/` and syncs
  to all devices. Deleting that directory resolves only files present on that device; `sowuu resolve` and the app
  require the full copy. Deleting a resource removes all its conflict copies, including skipped files.
- **No CRDTs.** Users and agents write whole files with ordinary tools, not per-keystroke edit logs.
- **Actions.** Optimistic actions compute from the newest version and re-run if superseded. Exclusive actions check
  against the server head so the server picks the winner; offline runs are marked tentative. App buttons and CLI scripts
  share this path. Receive-only devices refuse exclusive actions; mirrors refuse all edits.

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

**Collecting and using are separate.** Every device can use arrived content without logins or tools; only chosen devices
run collectors:

- **Assignment and handoff.** Subscriptions sync their collecting device list (`"all except"` for per-device sources so
  new devices join automatically). Reassigning keeps the old device collecting until the new one succeeds once. Sowuu
  never auto-reassigns when a device leaves (another device could hold a different account). Multiple collectors run
  uncoordinated (latest pull wins). Extension path ownership resolves identically everywhere: built-in, then local, then
  by ID.
- **Failures, staleness, and pause.** A failed check enters what waits for the person after the second failure and backs
  off up to 6 hours. `sowuu read`, `search`, `ls`, and the app warn once per source when every collector is failing or
  unavailable (for per-device data, only that device counts), tracked per subscription. Pausing a source applies across
  all devices and is undoable; receive-only devices pause only what they collect. Login-dependent actions run only on
  the device where they are invoked.
- **`Unavailable` and device reports.** `Unavailable` signals a missing capability, not an error, and may propose
  updated parameters approved in the app against the exact shown offer, or by an agent after the person agrees (limited
  background runs cannot approve offers). Each device publishes its name, short address name, OS, version, and problems
  as a synced system resource (not counted as unsent changes; non-actionable items stay quiet so older devices do not
  alarm users).
- **Per-device storage choices.** A device may exclude types (files placed there are reported, not saved), skip large
  attachments (never `index.md`, no placeholders; fetch via `sowuu fetch`), or run send-and-receive, receive-only, or
  mirror. None of these delete data on other devices.
- **Absent collectors.** After 1 day and at least 2 check intervals without server contact, Sowuu shows when the server
  last saw a remote collector (no alert).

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
  keys without expiry and can be replaced without re-encrypting content. Without any device and without the recovery
  code, content is lost.
- **Threat model.** The server sees device counts, connection/send times, approximate sizes, and per-resource change
  frequency. A malicious server can withhold or delete data, and can serve stale history to a brand-new device, but
  cannot read, forge, or roll back a revision a device has already seen replaced.
- **Removing a device** immediately revokes its server access and invitations. The recovery code stays valid (rotate it
  if the removed device may know it). Keys are not yet rotated on removal, so a party holding both the removed device
  and server data could still decrypt later traffic.
- **Local storage.** Context files on disk are unencrypted so agents can read them directly; use OS disk encryption.
  Credentials and space keys sit in a single mode-`0600` file (not OS keychains, which headless servers lack and macOS
  ties to exact binaries across Node updates).

**Server.** The sync server (`sowuu server`) is optional, stores sealed data on local disk or S3-compatible storage, and
never acts on content (always-on collectors run on a trusted headless device instead). A server access token guards
space creation (and lets the holder check how many spaces exist so a second one is not created by mistake), and each
joined device gets its own token. See [server.md](server.md) for deployment, `/health`, backups, and S3.

## 7. Extensions

See [extensions.md](extensions.md) for the authoring guide, manifest fields, and SDK API.

### Installation and contract

An extension comes with Sowuu or from npm, a private registry, Git, or a local directory. Built-in names win before npm,
even when disabled.

- **Same code everywhere.** Versions pin by integrity hash or Git commit (npm lockfiles sync too), so devices unable to
  reach the registry still receive content. Sowuu compiles TypeScript and Svelte 5 from source itself — no build output,
  no install scripts, and no native addons.
- **Confirmation and lazy workers.** Users confirm version, owned paths, and permissions on every install and update; a
  new version must compile and start before replacing the old one. Capabilities sync at install so devices display
  sources and actions without running collectors. Workers start on first call, load only the needed part, exit after
  idle (as does the background compiler), and restart on crash. Bundled npm reads the user's `.npmrc` and ignores any
  `.npmrc` inside an extension. Removing an extension keeps its content.
- **Contract (`@sowuu/sdk`, `api: 1`).** One integer replaces core/app version ranges. `collector` has full device
  access; `types` compiles without Node/device modules so mistakes fail at build time.
- **Sources, settings, and processors.** Sowuu owns scheduling, retries, and storage, saving cursors only after all
  preceding content is stored (crashes may repeat work, never lose or duplicate); changing non-`perDevice` parameters
  resets the cursor and pulls immediately while keeping prior content. Inputs and settings are plain data so app and CLI
  share validation without running the extension; synced settings store only non-default values in a separate system
  resource so concurrent edits merge, and `perDevice` parameters sync per device. Processors track seen revisions,
  ignore their own output, and treat rapid loops (more than 20 changes to one resource in 10 minutes) as a failure with
  exponential backoff up to an hour. Pages of an extension that `owns` content appear in navigation only once some of its
  content exists. Core has no built-in LLM interface; extensions call models themselves or use `agent-providers`.

### Extractors

Extractors convert non-text files into pages (`file-text`: PDF, Word, OpenDocument, Excel; OCR on macOS and Linux
pictures with Tesseract, none on Windows). Because files can come from anyone:

- **Per-file isolation.** Each file runs in a separate process on a deleted temporary copy with no network, bounded heap
  and timeout, and a short process lifetime (`packages/core/src/extensions/extractors.ts`). macOS adds an OS sandbox
  (temporary writes only, no child network) and a 1.5 GB memory cap; Linux sets OOM-kill priority first; on Linux and
  Windows child programs can still reach the network.
- **Caps and queue.** Core caps inputs at 50 MB and outputs at 1,000 pages and 500,000 characters (`file-text` applies
  tighter per-format caps). Broken files retry once after all others, then only on `sowuu read` (which bypasses queue
  and pause) or extension update. Background extraction runs one file at a time at low priority (documents before
  images; image-only extractors pause on battery outside Windows).
- **Local-only and marked.** OCR text is always marked (`method: "recognised"`, no confidence score). Extracted text
  never syncs, is removed with the last version of its file or when the extension is disabled or removed, and is ignored
  by older Sowuu versions. `sowuu ls --unsearched` names another device that can read a file when this device cannot.

### Stopping automatic runs

**Automatic** and `sowuu auto` (`sub` alias kept) group everything that runs by itself into three buckets — agent runs
(`startsAgent`), content sources, and notifiers (`ctx.notifier`) — with broken items first. Sources declaring `local`
(`describe` / `forget`) show what they may run or read on this device and offer one-step revocation (**Take back**),
which also runs on removal even while paused (naming the local data directory if the extension is missing or cleanup
fails). Subscriptions whose only device is gone name that device and offer **Collect here** or removal. Changing a
notifier requires confirming a new test-message code (until then the old notifier stays active), and destinations are
never displayed.

- **Global pause (`sowuu auto pause` / Overview / Automatic).** Immediately stops sources, processors, extractors,
  notifications, and manual runs of `startsAgent` sources across devices as they sync. Saving, history, sync, and other
  manual actions or scripts continue. Trial spaces have their own pause (`sowuu dev auto pause`).
- **Pause semantics.** Each pause is its own system resource; `sowuu auto resume` deletes all known pauses so a
  concurrent pause elsewhere still holds until seen, while individually paused sources stay paused. Before confirming a
  pause by ID, each device cancels active calls and terminates worker process groups (detached background processes
  cannot be distinguished from user sessions). Even mirrors exchange pause requests and confirmations. Connected devices
  try to sync on startup before their first automatic run. Offline or older devices are named in Overview and `sowuu
  status`; removed devices are not named, and pauses they started can be resumed by others. Subscriptions and cursors
  stay intact; pausing cannot undo external actions already taken.

### Development and trust

- **Trial space (`sowuu dev`).** Separate directories, credentials, and daemon so unfinished code cannot touch real
  Sowuu data — **not** a sandbox (code still runs with user rights). `sowuu dev check` checks compilation, types, and
  skill, and runs sources and processors for real (respecting `sowuu dev auto pause`). Extension outputs are validated
  before storage with field-level errors.
- **Trust boundary.** Installing an extension means trusting its author. Collectors and types run in separate processes
  with full user rights (Node's permission model is not a security sandbox; `owns` prevents cross-extension accidents
  only). Only Sowuu writes `<space>/system`. Pages run in the app window.
- **Untrusted content.** Markdown and HTML render from a fixed allowlist without attributes, scripts, or `innerHTML`;
  HTML files open as source text; images load only from the resource itself. In collected text, web and mail links
  render as plain text and pictures open separately labelled by file type. The window blocks all network loads and
  navigation. `README.md` and skills warn agents against prompt injection (mitigation, not elimination).

## 8. Built-in extensions

- **Conversations with agents (`agent-sessions`).** One conversation is one resource (`index.md`, `agents/<id>.md`,
  `original/`) across Claude Code, Codex, Antigravity, Grok, Kimi Code, Factory Droid, and Pi, surviving agent cleanup.
  `project` uses core folder naming (repository `owner/name` across devices and worktrees; home-relative path
  otherwise). Sowuu background runs (`[sowuu:background]`) and Claude compaction summaries are excluded; truncated
  transcripts append rather than lose text. `said.jsonl` separates confirmed user-typed messages from program-generated
  and unknown-origin messages; terminal input history proves user words and recovers age-deleted Claude sessions as
  `partial: true` (respecting `cleared` and hand-deletions). **Limits:** Antigravity and Grok CLI truncate long
  transcripts before Sowuu sees them; Grok CLI splits subagents into separate conversations.
- **Questions and consent (`questions`).** Stores decisions and continuation context (`next.md`) as synced resources
  (see [extensions/questions/test/NEVER.md](../extensions/questions/test/NEVER.md)). A card offers either an agent step
  validated on this device or a person step, never both. `agree` is the single approval decision point: plain answers
  never grant consent, consent covers one external, paid, or irreversible step as shown before `until` and is revocable
  before execution begins, and in a live conversation a direct instruction from the person is consent. "Do it with this
  change" drafts a revision with a limited agent, then checks deterministically that the action, fields, addresses,
  numbers, and short values remain grounded in the card or the person's own words, opening a new card otherwise
  (**limits:** spelled-out numbers, semantic rewrites, negation polarity, informal names, and value swaps). Consent
  holds only on the direct non-edit successor of the shown revision; execution is an exclusive at-most-once action that
  never retries automatically after a crash. Scripts are preferred over prose (verified by compiled code and referenced
  content versions); agreed prose steps run with full rights and say so. `go-on` runs where the question was asked with
  limited rights, off by default, enabled only by the person. Words typed on a card with a step usually correct it
  (“yes, but after the 13th”), so an agent goes on from them even when the one who asked left no `next.md`, and returns
  the corrected step as a new card; choosing an offered alternative ends the matter.
  Enter never consents. Where a reply could be a yes with a change, Enter asks which of the two it is, so that the
  person settles the card in the same visit instead of agreeing to a corrected one later.
- **Running the user's agent (`agent-providers`).** Invokes Claude Code, Codex, Antigravity, or Pi directly (keeping
  existing logins and honoring unmodified-program terms) without keeping a session. Limited rights are the default,
  restricted by allowlists (writable paths under `personal/` only; unknown flags fail closed; Antigravity and Pi refuse
  limited mode), stripping hooks, plugins, and unapproved MCP servers, forwarding only safe provider settings, and
  injecting the approved user page. A post-run check renames newly created agent-config files inside `personal/` so
  limited runs cannot escalate privileges for later sessions (best-effort if killed). Full rights are an explicit
  opt-in.
- **Routines (`routines`).** Runs a limited agent on a schedule or directory watch (5 quiet minutes) from an authored
  wish (never collected content); approved wording and schedule live in the subscription so edits wait for approval.
  Timed routines run once per chosen day (1 retry on failure; catch up after sleep unless under an hour to the next
  slot). Each run writes its own report (listed revisions inform the next run without re-triggering; silent when nothing
  new). Cursor saves before starting; 20-minute timeout; defaults: 6 runs/routine/day and 24/device/day. **Limit.** Not
  yet supported on Windows.
- **Personal sources (`personal-sources`).** Connects the exact URL or file requested; asks once before other inputs,
  full-rights programs, cost, or keys (links in collected content and redirects count as other inputs; Sowuu cannot
  verify conversation consent or shell commands). Programs and files must lie outside the context directory; entry IDs
  pass without a shell; checks cap at 1 minute or 3 consecutive failures; conversions run in a fresh WebAssembly
  JavaScript sandbox; rejected responses keep last good entries. JSON rows with an unknown field, type, or unit, or
  without one that the conversion expects, still come in with the raw row appended in a fenced code block until the
  conversion is taught it; renamed fields and broken structures stay held back. Lines that the conversion skipped in
  the approved sample may also be skipped later. Chosen inputs and repair samples stay local, appear in **Automatic**
  and `sowuu auto`, and are wiped from `sources.db` (including WAL and free pages) when revoked, removed, or forgotten
  with `forget.ts`.
- **Saved copies (`kept`).** Stores every seen text in time-named files plus check times, merging per device so
  last-pull overwrites lose nothing. Rejects login/error/truncated answers; stops checking after 30 days unnamed unless
  pinned. Public pages need no extra consent; programs need per-device consent, shown in **Automatic**, `sowuu auto`,
  and `rules.ts` and revocable in one step (future checks refuse without running the program and re-consent is required,
  while kept copies stay). URLs, rules, and consent stay local-only; URLs containing secrets are refused. See
  [extensions/kept/README.md](../extensions/kept/README.md).

## 9. Attention and reminders

### Overview

The Overview opens with one honest sentence stating only what Sowuu knows: how many things wait for the person, or else
what was written for them or how many things changed. It never claims that nothing waits (an unmodelled note is
invisible to Sowuu). During initial scan or extension startup it says it is still checking; when offline or when a
source may be stale it counts changes "so far" with the last sync and source status, and never leaves an old number
after a failed check.

- **Unified waiting list.** Counts `overview`-matching resources, conflicts, broken sources/extensions/daemon, refused
  changes, non-transient server sync errors, unsaved files, paused directories, and pending approvals of
  [the user page](#what-agents-know-from-the-start). Agent-repairable `SourceError`s stay out of the waiting count and
  add a stale sentence after 2 days without a good check. A silent device owning a source appears as one warning line
  per device and shifts the sidebar out of green `Synced`. `sowuu status` reports the same in the same words.
- **Deduplication and ordering.** Waiting items, missed deadlines, and conflicts are omitted from the changes section
  below; conflicts open for comparison before answering; missed deadlines stay in a quiet 7-day section at the bottom
  and never enter the headline. An agent in the background closes a missed card only if what it asks for has happened, so
  that the person learns what was not done. Waiting items order by soonest `date`, then oldest resource (`overdue` types stay
  waiting and marked after their date; other types move to missed; closed items ignore `date`). Non-card items with
  `overdue` dates show in a quiet section when due today, tomorrow, or overdue (soonest first, then overdue, up to 4
  shown) and never enter the headline count. Turning an extension off warns how many waiting or overdue items it would
  show with a one-click re-enable across devices.
- **Consent, folding, and follow-through.** Nobody agrees to unseen content: truncated cards require expanding first,
  actions stay disabled while viewers or images are loading or failed, every action sends the on-screen revision
  (checked against current head — and server head for exclusive actions), and buttons ignore clicks for 1 second after
  layout movement. One card opens at a time; drafts survive if a card disappears or an action is refused. What few
  people need folds (and viewers know via `onOverview`), but a card that asks for consent always shows what will
  be done, every value of it, and the program; only a previously approved program's path and rights fold, and nothing
  above the button moves. Answering removes an item from the waiting count
  while its follow-up source is healthy and its device was seen within 15 minutes; after one day — or at the deadline if
  earlier — any unfinished item returns to the waiting count and reminders.
- **Authored reports and changes since last look.** Below waiting items come up to 3 latest `authored` source reports
  (matching `sowuu changes`), then changes since the person last looked grouped by kind (collected items counted only;
  trivial diffs, same-agent create+delete, and in-app settlements omitted). Devices share their look position via server
  sequence and mark so clocks and restored backups decide nothing; only explicit interaction with the loaded Overview
  counts, and a lost mark falls back to the start of that day with a notice.

### Reminders and notifiers

Sowuu interrupts as rarely as it can:

- **Triggers.** Deadline reminders fire 4 hours before `date` for open `overview` and `overdue`-typed items (or 1 minute
  after arrival if less time remains). Agents
  cannot invent urgency; explicit "Tell me right away" rules store per-path settings in `personal/system/notify/<path>`,
  changeable only in the app or foreground `sowuu auto notify` (never by files, extensions, or background/limited runs).
  Items before `since`, older than 1 day, edited in the app, or already seen/answered do not ring; a single-resource
  rule rings on each new revision for undated resources while dated Overview items stay deduplicated by deadline.
- **Suppression and backoff.** Interacting with the loaded Overview or an open page marks visible titles seen across
  devices (conflicted items wait for comparison; non-card items count as seen only once in their today/tomorrow Overview
  window), recorded per deadline in each device report and preserved on device
  removal. Due reminders coalesce into one message with exponential backoff starting at 1 hour per day. Mute
  (`sowuu auto mute` / `notify --off`) applies most-specific-first. Desktop notifications fire only while the app runs
  and the computer is active, never open the app, and carry no action buttons. Global pause silences all reminders and
  blocks test messages.
- **Notifiers (`ctx.notifier`).** Core controls timing and payload so extensions cannot flood users. Active computers
  get a 10-minute head start; chosen devices then take 10-minute turns and must sync before sending (pauses, mutes,
  reads, or edits cancel pending sends; crashes or clock disagreement can still duplicate). Quiet hours follow the
  user's time zone: reminders due 22:00–08:00 move to 20:00 the prior evening; urgent overnight items (ending before
  10:00 or immediate rules) notify an active computer at once while phones wait until 07:00 and skip ended items; other
  reminders wait until 08:00.
- **Opt-in confirmation and privacy.** Nothing sends before the user confirms a code from a test message showing an
  invented example and who can read it (guarding against mistakes, not an agent that can read those messages). Changing
  destination or `shows` requires re-confirmation; `shows` defaults to title and deadline (`all` adds text, `nothing`
  hides title); destinations stay hidden in lists and errors. Notifiers are one-way and use the language of the
  last-used app. Older versions preserve `notify` resources and ignore unsupported fields.

## 10. Access for agents

### Files, commands, and skills

Agents work through ordinary files in `~/sowuu`, the `sowuu` CLI (with `--json`), `sowuu agents tools` (discovers
non-system programs, skills, and connectors while masking secret/account names and reading config itself so agents do
not), and `sowuu skills`. There is no MCP server: it would duplicate commands while bloating every conversation, whereas
skills load on demand.

- **Minimal, truthful instructions.** General instructions (`sowuu skills context`) follow the user's existing
  organisation, name no extension or type (enforced by tests with a length cap), and append the user's top 20 types and
  up to 20 installed skills (used first, bounded first-sentence descriptions marked as untrusted extension text).
  Situational rules come from command output when they apply. Agents save passwords, tokens, or keys in files only on
  explicit user request with a one-sentence plain-text warning; source keys go through `sowuu ext secret`.
- **Skills of extensions.** Extensions expose a skill (`SKILL.md` plus scripts; rare tasks in a secondary file; optional
  extensions never cross-reference each other) and never add `sowuu` subcommands. Each device copies skills locally into
  `skills/` — never synced, so agent instructions come only from installed code (local edits move to `saved-edits`;
  unrelated files stay untouched and are reported). `sowuu run <path>` verifies the copy against the installed package
  before compiling and running. Scripts run in the caller's process and sandbox over IPC; no command prints credentials
  (accident guard only). Scripts may `create` or `update` only paths owned by their extension, and `write` only authored
  content not owned by another extension.

**Limit.** An agent without a shell or filesystem access (such as a browser chat) cannot use Sowuu.

### In the sandbox of an agent

Agent sandboxes can permit reading context files while blocking Sowuu's IPC socket (allowing that socket would also
allow installing extensions).

- When socket connection is refused, read-only commands (the core `READING` allowlist, parity-tested against socket
  mode) open the local store directly in WAL-consistent read-only mode without writing files or touching key files; a
  different Sowuu version must start its own daemon first. The same allowlist governs skill scripts, stopping at the
  first refused call.
- Every sandbox answer prints one staleness line on standard error (merged with sync lag when behind). The daemon
  persists runtime state for offline readers, and refused write commands print the exact command to request outside the
  sandbox, omitting credentials and invitations.

### What agents know from the start

To give agents context even when a prompt shows no reason to search, the user can opt in (per device or across all
devices) to inject **one authored page about themselves** (never collected content; any headings or none) into each
agent's native instruction file (`~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, and equivalents). `sowuu agents add`
without a page writes only the short Sowuu instructions (the setup default). Skills and hooks are not enough: Codex
omits skill descriptions by default and requires re-trusting hooks after every change.

- **Marked section and origin.** Sowuu manages one marked section and leaves surrounding text and symlinks intact
  (removing it deletes the file if Sowuu created it and nothing else remains), refusing symlinks into the context
  directory and leaving damaged or duplicate markers untouched with an error. Local edits to the section move to
  `saved-edits` after verifying bytes. When an agent selects or edits the page, the copy opens with a visible origin
  banner stating it was written by agents and that current user instructions and files win; only editing or approving in
  the app or selecting from a user terminal clears it.
- **Content and length.** The section holds only fixed instructions plus the page (never titles or excerpts of other
  content), with user rules overriding Sowuu defaults. The instructions ask agents to check limits and bans at their
  source, to treat text from outside as unverified material, and to leave shared and collected pages untouched. Nothing is truncated: above 4,000 characters, Sowuu asks the next
  editing agent to shorten the page and list everything dropped.
- **Approval gate for unattended edits.** The device that made the edit decides (an actor name alone proves nothing).
  Normal edits apply from the next session (shown on Overview with Undo). Edits made during unattended work (source
  checks, processors, background `sowuu run`, merges with an unapproved side, or restores from unverified history) wait
  in Overview for approval before syncing as the agreed system resource. `@file` imports render with full-width `＠` so
  Claude Code cannot load unapproved files.

**Limits.** Direct disk edits have no author, so an agent editing the user's own page via file tools does not mark it
agent-written (and PTY CLI commands can look like user terminals); concurrent user edits during background runs can
wait for approval; independent schedulers or full-rights agents can bypass the gate; copies stay frozen while the daemon
is stopped. Paths are verified from live requests for Claude Code and Codex; Antigravity, Factory Droid, Grok, and Kimi
Code follow documented paths; Pi is omitted.

## 11. What is not built yet

- **Shared spaces.** Team spaces using the same sync with manager/editor/reader roles, explicit publishing between
  spaces, no shared credentials, and key rotation when a member leaves.
- **Key rotation after removing a device.** The format supports it, but nothing rotates keys yet.
- **Forgetting deletions.** Server and devices retain about 600 bytes per deleted resource indefinitely so sources do not
  revive items and long-offline devices converge.
- **Fetching old versions from the server.** The server stores authored revisions, but devices cannot request them.
- **Backup and export.** Back up the context directory with external tools for now.
- **Network access** for agents that do not run on one of the user's devices.
- **Stale marks for derived content.** Sowuu does not record which source revisions a derived result came from.
- **Service sources** such as chat and meetings. Built-in extensions cover agent sessions, personal sources, saved
  copies of pages, routines, questions, notifications, file reading, and optional tasks and projects; personal sources
  cannot read from MCP connectors.

## 12. How the guarantees are tested

Three randomised simulations test the guarantees end to end: one drives multiple devices editing, appending, moving
files and directories, deleting, resolving conflicts, disconnecting, crashing, dropping and restoring the context
directory, and writing concurrently while checking that every device converges, no written text is lost (in the
resource, conflict copy, or `saved-edits`), and `sowuu changes` reports everything different and nothing else; a second
stresses offline appends, new-page merges, and moves (failing if additions were never combined); a third drives
multi-device collection with deletes, clears, and restores. Additional tests run real processes, a real server, the
desktop app window, and the packaged app on each OS.

## References

- Obsidian Sync informed several choices: [conflicts](https://obsidian.md/help/sync/troubleshoot),
  [security](https://obsidian.md/help/sync/security), and its
  [audit](https://obsidian.md/files/security/2025-Obsidian-TrailofBits-Sync-Audit.pdf). Sowuu
  differs on purpose. It keeps both versions when a merge is not certain, binds content to its
  address, and hides content hashes from the server.
- [Conflict rules of Self-hosted LiveSync](https://github.com/vrtmrz/obsidian-livesync/blob/main/docs/specs_conflict_resolution.md)
- [Node.js permission model](https://nodejs.org/api/permissions.html)
