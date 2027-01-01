# Design of Sowuu

Sowuu keeps a person's context as ordinary files and syncs them between that person's devices with
end-to-end encryption. Context is what an agent needs to know: earlier agent sessions, tasks, notes,
articles, or anything else. Any agent that can read files can use it.

This document says what the system guarantees, why it works this way, and where its limits are.
A change that alters the behaviour updates this document too. [Section 10](#10-what-is-not-built-yet)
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

## 3. Resources

### Addresses and files

A resource is a directory, such as `~/sowuu/personal/todo/k3f9x2`. People and agents name it by this path, because they
use paths for everything else in a terminal. Every command prints and takes it.

The context directory can be somewhere else on another device. So what is stored refers to `sowuu://personal/todo/k3f9x2`,
the address, which begins at the context directory. It is in links and in fields such as `project`. The command line
turns a path into the address, since only it knows the present directory. It accepts the address, the directory or its `index.md`.
An address can also be short: `personal/todo/k3f9x2` or `todo/k3f9x2`. A path that exists in the present directory comes
before that, and below `personal` every other path is relative too, also when nothing is there. So what a command means
does not depend on what was deleted, and `sowuu rm note/plan`, given twice, never reaches a second page. A command that
finds nothing names what is similar and does nothing. Where a command takes a type, as `sowuu ls` does, `note` and
`agent-session/codex` are always types, and a directory begins with `./`.

```text
~/sowuu/
  README.md                         explains the directory to agents
  AGENTS.md, CLAUDE.md              your own, optional. They stay on this device
  skills/                           generated: how to work with the content of each extension
    todo/
      SKILL.md
      scripts/due.ts
  personal/                         space
    todo/                           type
      LIST.md                       generated: title, date, status, whether it is gone at its source
      k3f9x2/
        index.md                    metadata and text
        notes/2026-12-27T101500-3fa9.md
    agent-session/codex/laptop/019e413c-…/
      index.md
      said.jsonl                    which words of the page the user wrote, as far as the source knows
      original/session.jsonl.zst    unchanged data from the source
```

- Every resource is a directory with an `index.md`, even when it holds only text. An attachment can
  then be added later without a new address.
- Setup checks for a new or empty context directory before saving it. An existing folder can go inside
  at a free path such as `personal/note/archive`. Sowuu reports loose files together by directory.
  One `index.md` introduces the entire folder to agents. The app and `sowuu scan --create-index <directory>`
  offer to add this first page, optionally with a sentence pointing to the owner's instructions. The app calls
  this saving the folder, since a person wants that and not a file.
- `index.md` has metadata as YAML frontmatter, then Markdown. Address and type follow from the path,
  so they are not repeated in the file, where they could become wrong.
- A search finds words across the files of one resource and in their names. Letters with and without accents find each
  other in both directions, including `ß`/`ss`, `ł`/`l`, `ø`/`o`, `æ`/`ae`, `œ`/`oe`, and Cyrillic `ё`/`е`, while keeping
  Chinese, Korean, Russian `й`, and Japanese dakuten (`が`/`ぱ`/`ビ`) distinct. This holds for whole words, also with a
  hyphen, and not for a part of a word. A letter that a Mac wrote in pieces is the same letter. Words of five or more
  letters also find close word forms after exact hits, without per-language dictionaries. Numbers, codes, links, and
  file names stay exact, and so does a word in capitals only, which is more often a code. Resources with all words as
  they were asked for come first (and of these the ones whose title matches), so similar ones never push them out of a
  limit. Within a resource, a file with all words, one of them in another form, comes before a file with only some of
  them. Every line with another form says so, because agents often see only single lines of an answer.
  Each resource shows five files, or down to two when
  many folders match, so that a large one does not push the others out and an agent does not read long lists. Then it
  says how many more there are and the command that lists them. A search in one resource shows fifty. Each word
  that is in any file is in one of those shown, as far as there is room. Text from a conflict copy is marked as the
  other version.
- Names of files count as text, not as a title. Plain words match names without their ending, so `json` or `pdf` does
  not pull every attachment ahead of text; a query with a dot such as `poster.pdf` matches exact file names with their
  ending. Names of files without text, such as pictures, count too.
- `original/` holds raw source data, often another copy of the readable text, and stays out of search.
- Search uses the title and body of Markdown, the readable text of SVG files without markup, and the text of other
  files as written, including markup.
  It recognises UTF-8 and UTF-16 attachments with a byte order mark by their contents. In a mail it decodes the
  headers and the parts that are text, and in calendars and contacts it joins wrapped lines. An extension can read
  what is no text, such as PDFs, office documents and pictures (see [Extractors](#extractors)). Search marks words that
  were recognised in a picture, since they can be wrong, and names the page. It reads up to 1 MB per
  file, with 4 MB besides `index.md` per resource.
  Within those 4 MB, the `index.md` of each conflict copy comes first, then the smallest files.
- Search also finds text and numbers in the fields of `index.md`, including lists. It shows the matching value with
  its field, such as the sender of a mail. Field names, nested records, Sowuu addresses and technical fields such as
  IDs, revisions and cursors stay out. A date matches the full day or a more precise time. Numbers keep their leading
  zeros. Latin words and numbers match from the start of a word, Chinese anywhere. Results with every word in the
  title or text come first.
- In a writable collection, **+** creates a folder there, named after the title that the person enters. What some
  system cannot store is left out of the name, so "Did she call?" is fine. Changing the title later leaves that
  address alone. What an extension creates, such as a task, gets a random ID instead: two offline devices choose
  different addresses, two tasks can have one title, and older devices can read them.
- Search includes collection and folder names even when the heading is different. `LIST.md` links to each
  first page. Link targets percent-encode each segment once. The list contains no summary, so it needs
  no model. Sowuu writes it again as soon as something else changes it.
- What no longer exists at its source is marked `gone at its source` in `LIST.md`, the command line and the app.
  A device also shows it as a YAML comment in the local `index.md`. Only the flag `goneUpstream` in the origin syncs.
  An older device can set it or clear it, and the extension always gets its own metadata unchanged.
- Resources refer to each other by address. Sowuu keeps an index of backlinks. A resource has one
  place, and there are no symbolic links.
- A reference stays when what it refers to is deleted, so that bringing that back restores it. Until
  then the app shows the last title and says that it is deleted.
- In a resource with several files, the app understands links between them as editors of Markdown folders do: a path from the
  directory of the text, or else from the top, and `[[name]]` for the nearest file with this name. Nobody has to change a folder
  for Sowuu. A link without a file says so, and one that several files match shows all of them. They follow from the texts and
  the list of files, so nothing about them is stored. The index of backlinks has only addresses.

Below the space, names can use any script, capitals and spaces. Addresses use NFC and preserve case.
Each part fits in 100 Unicode code points and 255 UTF-8 bytes, the full path in 400 UTF-16 units.
Names must work on macOS, Linux and Windows. Reserved names, a final dot or space, control characters
and text direction overrides are reported by `scan`, `status` and the app. Look-alikes keep distinct addresses.
Sowuu checks case folding and the actual directory at each level. A conflicting incoming folder stays
readable in the store without replacing the local one. It is reported with what to do: when the person renames the
local one, and that deletion is recorded, the other is written. A folder renamed only by case moves like any
other. It counts as deleted under the old name only when nothing is there any more or its content is saved under the
new one. An address in the original lowercase form stays the same when somebody capitalises its directory on a disk
where both names lead to it, so `Note` is still `note` and older devices keep it. Any other ambiguous spelling
never implies a deletion.
A file and a directory cannot have the same name. The same rules apply to files found on disk, to what an extension
writes, and to the result of a merge. Sowuu checks them when content is written, not when another
device fails to download it. It reports files that it does not save, also those outside of any resource.
Only `README.md`, `AGENTS.md`, and `CLAUDE.md` in the root of the context directory are left alone.
No space can have the name `skills`, because extensions keep their [instructions for agents](#skills-of-extensions) there.
Hidden files and names that mark temporary files (`~`, `.tmp`, `.swp`, `.part`, `.crdownload`) are
never content, and Sowuu does not report them.

**Limit.** A resource cannot be inside another one. When two devices create such a pair while offline,
both sync, but a disk holds only the first. The other one is reported there and can still be read and
searched. Pairs from earlier versions of Sowuu stay on the disk, and each resource keeps to its own files.

### Who may change what

| Kind     | Written by                  | When someone edits the files directly                             |
| -------- | --------------------------- | ----------------------------------------------------------------- |
| Authored | The user and their agents   | The edit becomes a new revision                                   |
| Synced   | The extension that pulls it | The original comes back. The edit is moved aside, with a notice   |
| Derived  | The extension that made it  | The same as for synced content                                    |
| System   | Sowuu                       | Not possible. System resources are never written to the directory |

Remarks about synced content belong in a note that refers to it.

System resources are the list of extensions, their settings, the subscriptions with the values of single devices,
pauses of automatic runs, the reports of the devices, and [what agents may know about the user](#what-agents-know-from-the-start).
They sync like other resources but
stay out of the context directory. An agent that can edit files must not be able to install code on
all devices.

**Limit.** For a direct edit, Sowuu knows the device but not the agent. Commands and scripts record who acted.

### History

Each change is a revision with all files, so any earlier version can come back. Restoring creates
a new revision. Authored resources keep all revisions. For synced and derived resources, only the
current version is worth keeping, because the source holds the rest.

A resource can hold many files that have a history of their own, such as 10,000 notes in one folder. So whatever shows or
restores a version also takes the path of one file: `sowuu history`, `read`, `diff`, and `restore`.

- The history of a resource names the files that each version changed. That of a file has only its own changes, and goes on
  under its old name where it was moved. A file counts as moved when exactly the same content left one name and appeared
  under one other. If another file had the name before, the name means that one in the versions of its time.
- Restoring a file makes a new revision in which only this file is different. Other files, and open conflicts, stay. The next
  device merges it like any other change, so what somebody wrote there in the other files stays too.
- Taking back a change (`sowuu undo <path> [version]`, or `sowuu undo --since <time|mark> [--until <time|mark>] [path…] [--except …]`)
  reverses that change under later edits by three-way merge with the current version as the local side, so later edits stay in place
  and any clash leaves the earlier text beside them as an ordinary conflict copy. `--dry-run` lists every page in the stretch sorted
  by lines removed first, flags pages edited several times within the stretch, and works in read-only sandboxes. Each page commits on
  its own so repeating after an interruption does no harm, pages missing earlier history on this device are named and left alone, and
  the output ends with the command that takes the undo back again.
- Restore uses the current name, or the last one before deletion. It refuses a name taken by another file. Older contents
  remain readable. Missing pieces of the chosen file are requested from the server and verified before the change.
- Restore checks the chosen file again after recording disk edits and after any download. The app checks from when the
  versions were opened. `sowuu restore --if-current <version>` checks from the version given, by default from the request.
- Content of an extension can be read and compared by file, but not put back, because its source would overwrite it.
- A revision has the complete list of files. With 1,000 revisions of 10,000 files, that is a gigabyte to read. So the database has
  a table with the changed files of each revision (`packages/core/src/history.ts`). It follows from the revisions, stays on
  the device, and is completed in small steps when somebody asks for a history. Reading a present file, saving and syncing
  do not wait for it. A command in a sandbox completes a missing or partial index in memory for that request.
  An older Sowuu can keep adding revisions.
- A version that only joins what two devices changed names no files. Each side names its own, compared with the last version
  that both knew. The device notes which one that was when it merges, since what came between may never have arrived here.
- A comparison of a whole resource stops after two seconds or 400,000 characters, and only names the files after that. Each of
  them can be compared by itself.
- In the app, each file has a page with its text, its versions, and a button that brings back only this file. The versions of
  the resource show both added and removed lines, offer **Take back this change** to reverse a version without overwriting
  later edits, and warn on **Restore this version** when later edits would be replaced. What the app cannot show says what it
  is and where it lies. A file that was deleted or moved still has its page.

**Limit.** A device receives one change for all that happened since the last sync. When a file was moved and edited in between, the other
devices see one file that is gone and a new one.

**Limit.** History belongs to a device. A device sends one change on top of what the server has, not
each step in between. It receives only the latest revision of each resource. A new device therefore
starts without old versions.

### What is different since last time

Whoever comes back to the context, a person, an agent, or a program, asks `sowuu changes` what is different since then. It
compares two states of the same device, for any kind of content and down to single files and lines.

- **It compares, and does not list events.** A text that an agent saved twenty times is there once, with the
  difference. What was changed and changed back is only counted.
- **Each device notes the order in which changes became current there**, in its database (`moves`). Neither the time of a
  change nor the order on the server could say it: a change from another device can be days old when it arrives, and a
  device also has changes that it did not send yet.
- **It says both when something arrived and when it was written** (`time`, `written`). "Since yesterday" has to include what a
  device wrote a week ago without a connection, and whoever reads it has to know that it is a week old. The second comes from the
  clock of the device that wrote it, so it is only shown, and never later than the arrival. A merge is as old as the
  newer of its two sides, because nobody wrote anything new.
- **Whoever asks keeps a mark**, such as `laptop-1857-3fa9c2`, which the last answer gave. Sowuu remembers no readers. The name of
  the device in it is for people. The last part belongs to what this device noted until that position. So a mark from
  another device, or one that is younger than a backup that was restored, is refused and not misunderstood. To tell
  them apart, Sowuu gives each position a random name when it prepares or issues a mark there (`marks`). A day works too, for a start.
- **A mark for a part is not one for the whole.** Who asked about tasks only has heard nothing of the notes, so the mark says
  what it is about, and a question about more is refused.
- **One answer covers everything, and a question about a path lists it.** Without a path, the latest changes are shown, one of
  each folder in turn, so that thousands of notes do not hide three tasks. The folders are those below a space, whether or
  not an extension knows them. What does not fit is counted there, and the mark comes after all of it. Below a path,
  the answer comes in parts. Each mark goes on exactly where its part ends, so whoever stops gets the rest the next time.
- **Nothing is left out silently.** The counts say what was deleted and what has two versions, and stand with the command that
  lists them right above the next mark. Programs get the same as data (`rest`). All parts are about the moment of the
  first answer, so that no part has to correct an earlier one. What changes in between is in the next answer. A long text
  or a long list of files is shortened, and the answer names the command that shows all of it.
- **Content from sources is counted**, by type and source, because thousands can arrive at once. What a person or an
  agent did to it, such as deleting it, is counted apart. Below a path, each is listed. Only its present version is kept, so
  what changed in it cannot always be said, and then the answer says that.
- **Comparing two texts has a limit of work**, because everything else waits meanwhile. Few differences are found exactly in a
  text of any length. Where a long text is different almost everywhere, a whole part counts as replaced.
- **An older Sowuu that opens the same database notes its changes too**, because triggers of the database do it.
  A database from before gets the order from its history. What arrived from other devices until then has no time of its
  arrival, and an answer that goes back so far says so.
- When discarding old versions of collected content, a device keeps when each resource appeared or was deleted, and
  its last move in each answer that can be read on. So even after cleanup, the remaining parts still name it.
  Content that a source changed and changed back then counts as changed, because nobody can compare it any more.
  If earlier cleanup left a gap before the mark and the next version cannot confirm which one came before it,
  Sowuu counts the change without claiming to know the earlier text.

**Limit.** For a change from another device, the answer names who made the last version that it sent, and not everybody who worked
on it there in between. A file from the last seconds is missing until Sowuu has looked at it, and one that cannot be read
until it can. It is then in the next answer, which goes by the order of changes here. Only a day as the start depends on the clock of
this device.

### Deleting

A deletion is a revision too. For content that a source collects, it also has to say what happens when the
source offers the item again:

| What the user does                  | What the source may do                                                        |
| ----------------------------------- | ----------------------------------------------------------------------------- |
| Deletes one item                    | Nothing. News of the item does not bring it back                              |
| Clears all that a source brought in | Bring back what it still has, as soon as somebody collects it again           |
| Wants a deleted item back           | The same, unless its last version is still on this device and returns at once |
| Writes something at its address     | Nothing. What the user wrote is no content of the source any more             |

- The revision of the deletion has the optional fields `mayReturn` and `wanted` for this. `wanted` says that somebody
  asked for the item. An older Sowuu carries both along and brings nothing back. `content` is a hash of what was there,
  so that a device that was away does not bring back an older version that it still has. A user there who asks for the
  item waits for the last version, and gets the older one by asking once more.
- Clearing leaves alone what the user deleted before, and everything that no source collected. It says beforehand
  how much goes, and which devices still collect it.
- Clearing applies to what this device knows. What another device has not sent yet arrives later, and can be cleared
  then. Deleting it by itself would be wrong, because nobody has seen it when they agreed.
- Everything can be wanted back, also what no source collected. When the content is on another device only, that one
  restores it. This includes a device that was away: it keeps its copy when it hears of the wish together with the
  deletion, and restores it when it had heard of the deletion before.
- A source can say that items became part of others. Their own resources then go, and may return. They stay while
  the other one is not stored.
- Many sources list only what is new, so they would never mention an old item again. When an item may return, each
  device that collects forgets the position of the source. The source lists everything once more, and Sowuu
  fetches only what is missing.
- A device sends changes of settings first. When a subscription goes together with its content, the devices
  that collect hear of the subscription before they lose the content, and do not bring it back.
- Each device remembers the titles of what was deleted there. A device that joins later sees only addresses.
- Freeing the space takes up to a day. After many deletions, each device does it as soon as they are sent. It then also
  writes its database anew, because the search index keeps the text of what was deleted until then. Meanwhile it
  answers nobody, for about 5 seconds with a database of 600 MB.

**Limit.** Two subscriptions to the same source share its content, and nobody can tell which of them brought what. It
can only be cleared by its type or directory then.

**Limit.** A source can lose content that Sowuu still has. Agents, for example, delete their old sessions. What is
cleared and gone at its source does not return.

**Limit.** Sowuu 0.6.1 and earlier versions know nothing of `mayReturn` and `wanted`. When a device with such a version deletes a
single item while another device clears its source, or deletes again what was restored there, the item can return, also in an older version.
Update all devices first.

### Conversations with agents

A conversation is one resource, whatever the agent makes of it on the disk. Claude Code keeps other agents, the runs
of workflows, and long outputs in a directory beside the transcript. Codex writes a file for each agent, and goes on in
another file when the user returns to an earlier point. Others use databases. One adapter for each agent knows how its
files belong together (`extensions/agent-sessions/src/adapter.ts`), and everything after it is the same for all.

- What was said is in `index.md`, and what each agent did in `agents/<id>.md`. The complete files are in `original/`.
- The extension takes everything that is in the directory of a session, not only the names that it knows. A new
  version of an agent can add others.
- Codex names the thread that started an agent. One whose parent is gone stays a conversation of its own.
- An agent of Codex can begin with a copy of what was said before. The copy is left out of its text, and is still in the
  original.
- Agents clean up their files after some weeks. What was stored stays.
- Every conversation belongs to a project (`project`): the owner and name of its repository, which are the same on every
  device and in every worktree. Without a repository it is the path from the home directory. All temporary directories
  are one project, and so are directories that only differ by a date. The core gives this name (`folder.ts`), because a search
  for a folder has to come to the same one.
- Databases are only read. When a program has one open, the extension reads it together with its log. After a crash, it
  reads a copy, because SQLite would write beside the original.
- Work that Sowuu gives to an agent in the background is no conversation of the user, and is left out.
- Text that an agent shortens at the source is added to what was stored. If the two do not meet exactly, something is in
  the text twice, because that is better than to lose it.
- When Sowuu learns to store more of a conversation, it collects all of them once more. One that its agent has deleted
  stays as it was, for example without a project. Claude Code deletes soon, so its transcripts are then read from `original/`.
- When a conversation gets too long, Claude Code goes on with a summary of its own, in the name of the user. It is left out, because
  the user did not say it.
- Most of what stands in the name of the user was written by programs: one agent starts another, or a routine begins. What a
  program surely wrote is not counted as words of the user. What the user surely typed is, where the agent notes it: Claude Code since the
  end of 2026, Codex in the terminal, Droid. All other messages are unknown, and every answer says so.
- Claude Code, Codex, Antigravity, and Grok keep what somebody typed in the terminal, for the arrow keys. A message that is
  there was typed by a person. Each line proves only one message, because a program can send the same words again. An
  app that runs an agent leaves nothing there, so a message that is missing proves nothing.
- This input history outlives the conversations. Of one that Claude Code deleted because of its age, and that Sowuu never had, it
  gives the words of the user. They become a conversation that says in its first line that nothing else is left (`partial: true`). What Sowuu
  has whole stays as it is. What the user deleted in Sowuu, also with `sowuu clear`, does not return this way
  (`cleared`).
- What the user deleted at the source must not return either. Claude Code deletes a transcript when nothing changed in it for 30 days, or for as
  many as its settings say (`cleanupPeriodDays`, the only thing that the extension takes from them). So one that is missing earlier was
  deleted by hand. That is noted on the device, because it has to stay true when the conversation is old (`expiry.ts`). If the settings have a
  mistake, Claude Code deletes nothing, and the extension decides nothing. **What was missing and old already when Sowuu first looked
  can be either.** It comes back, because its age is by far the more likely reason, and whoever does not want it deletes it in Sowuu, for good.
- The other agents give back nothing. Codex deletes a conversation only when somebody asks for it (its source, 0.180.0). Grok deletes by age only
  if somebody sets that (`storage.cleanup_ttl_days`). Of Antigravity it is not known.
- Lines without the ID of a conversation are left out. So are commands such as `/compact`. Kimi Code notes neither
  a time nor a conversation, and Droid and Pi have no such history.

**Limits.** Antigravity and the command line program of Grok shorten a transcript when it gets too long. The extension keeps
what it stored before, but cannot get back what was shortened before it saw it. The format of the command line program of Grok
comes from its documentation, and agents that worked there are conversations of their own.

### Questions and consent

An agent that works alone meets decisions that only the person can take. `questions` keeps them as resources of their own, so
they reach every device, and the answer outlives the session in which they were asked. Whoever goes on is another agent, often on
another day, so a question also keeps what that one needs (`next.md`).

- **The person knows nothing of the work.** `ask.ts` refuses paths, addresses, and code in what is read at a glance, a question
  without what happens if nobody answers, and one that is open already. It tells the asker what was answered about the same before,
  down to the file.
- **A card offers what an agent does or what the person does, and never both.** Nobody could say what a click on a card with both
  would mean, so the program goes first and whoever goes on asks for the rest. A step in words names what does it (`step-with`):
  a program, or a skill or connection of the agent. `ask.ts` looks for it and refuses what is not there. Without a name the card
  is the person's: the text to copy, and "Done", which is an answer like any other. The page about this computer counts for more than
  a program that was found, because `ask.ts` cannot know that a program only reads. No list says which programs are good enough.
  The card shows the whole path of the program, as it shows the script, and the person judges.
- **"Do it" is there only while somebody would do it.** The viewer hears from the app whether `go-on` is turned on. If not, the
  card offers that first, and turning it on agrees to nothing. While the program is not there, the card is the person's, and it
  offers the step again once the program is back. If they have agreed already, the agreement stays, no agent starts, and the
  source tries again and says what is missing. A program can be away only during an update, and that must not undo a decision.
- **One matter, one card.** The same step to the letter is not stored twice. An agent can replace an open card (`replaces`) if it is
  wrong or done, not to say it better. A mail could talk it into that, so the reason is required and stays with the old
  card, where the changes of the day show it, and the earlier version brings the card back. What the person has decided
  cannot be replaced. Whoever goes on from an answer sees all open cards.
- **Whether a step is allowed is decided in one place**, by `agree`. If something the person said earlier should cover a step one
  day, it belongs there, without a card beforehand and with a trace afterwards.
- **An answer is not consent.** An answer decides what was asked, stays true, and can be given in any words. Consent is for one
  step that reaches others, costs money, or cannot be undone. It holds once, for exactly what was shown, and the step has to
  begin before `until`. Only the button "Do it", "Do it with this change", and `agree.ts` give it, and no plain answer does,
  because whether "yes, but …" agrees would be a guess. A later answer takes it back, if it arrives before the step begins.
- **"Do it with this change" is checked by a program, not an agent.** When the person types words on an open step card and
  presses "Do it with this change", a limited agent drafts the revised step (or turns it into a plain answer if their words are
  not a yes). Before anything runs, a program normalises Unicode (`NFKC` and all decimal digits to 0–9) and checks: the script
  and version or program and `words` are unchanged; no fields or list items are added, removed, or emptied; no unseen files are
  referenced; every address (anything with `@`, `://`, a path, or a letter/digit and letter across a dot) and every run of 7+
  digits (phone, account, IBAN) comes only from the same field of the original or the person's words; shorter numbers come from
  the card or their words (with today's/next month and year free only inside dates, and `:00` and 12-hour `pm` offsets free
  only inside times); and any changed short single-line value stands in their words as whole words (ignoring borders for CJK).
  Uncovered changes never run and open a new card quoting their words and listing the uncovered parts. Once sent, the card shows
  their words above what went out, not the old proposal. Limits: word numbers in prose ("sixty dollars"), rewritten semantics or
  promises, negation polarity ("not the 15th"), informal names/places without an address pattern, and swapping values already in
  the same field or short numbers on the card.
- **A card that comes back says what changed.** When a script step cannot run because something changed after agreement,
  Sowuu distinguishes whether the program was updated (noting that what it sends is the same), a named page changed, or a file
  changed.
- **In a live conversation, a direct instruction is consent.** When the person tells an agent to send or do something, the agent
  does it with the tool it has and shows what went out, asking only if the target is unclear or it would add something unstated.
- **One thing proves consent: the newest version is the direct successor of the one that was shown**, and it was not made
  by editing the file. An edit has no author, a merge has two parents, and restoring an old agreement has another
  parent. So a text that talks an agent into editing files makes nothing happen. An agent that can use every command could still
  run `agree.ts`. Sowuu trusts it to show the step and to pass on the person's words.
- **Each step happens at most once.** The server decides who begins, also after a device has left the space. Only a question
  that was never synced can begin alone. After a crash, or when Sowuu was stopped meanwhile, nobody knows whether a mail has
  left. So the step is not repeated, and the person decides. The price is a step that sometimes has to be agreed to twice.
- **A script is better than words.** The script of a skill runs without a model, with the options as they were shown, and only
  if its compiled code and the content named in the options are still the same versions. What it reads from elsewhere while it runs
  is up to the script. Words go to an agent with full rights, which hears what to do it with, and the person is told that it could deviate. A script that starts an
  agent or agrees to something is refused, because nobody would see that.
- **It goes on where it was asked**, because the logins and files are there. The source `go-on` starts an agent with limited rights
  for an answer, and for what remains after a step. An answer with nothing left to do finishes the question. Otherwise the
  card stays on the Overview until the work is done or withdrawn, and [nobody forgets it](#what-waits-for-the-person).
  The source is off by default, since each answer can cost a run. The person can turn it on for questions asked
  on this computer from the card or by asking the agent directly in conversation. Files, mail and other collected
  content cannot give that permission. The agent says what will happen after an answer. When it enables the source,
  it explains how to pause it. If a follow-up question still cannot be saved after one correction, the card shows
  the reason and waits for the person. Work already recorded does not run again.

`extensions/questions/test/NEVER.md` lists what must never happen, with what prevents it. Each line has a test.

### Many at once

Sources bring in thousands of resources, so nothing may assume that somebody goes through them one by one.

- Lists and searches take the same conditions: a type or path, words, a period, and values of fields. Whatever can be
  listed can also be counted, and selected as a whole, including what is not on the screen yet.
- A period consists of whole days [where the person is](#times-without-a-time-zone). It looks at the same time that lists show and sort by, so
  a conversation belongs to the day on which it began. A day without a time begins at local midnight.
- A type names what it can be narrowed down by (`filters`). Sowuu offers only values that occur.
- A type can also name what its resources belong to (`groupBy`), such as a project. That is one more condition, so
  everything that works for a list also works inside a group: words, a period, selecting and deleting.
- A type can name the date that matters for its resources (`date`), such as when a task is due. Lists, `sowuu ls`, and
  `LIST.md` then show it instead of the last change and are in its order: what comes next is first. For what still has
  to be done after that date, the type says when that is so (`overdue`). Without it, a date just passes.
  - A day without a time lasts until midnight where the person is. The overview and a list of several types stay
    with the last change.
  - `LIST.md` does not say "overdue", because the file stays the same when a day passes.
  - Each device remembers what its types say, so that lists keep their order while an extension starts.
- Deleting and restoring take many addresses. Sowuu does it in small steps, so that it answers other requests
  meanwhile.

### Times without a time zone

People and agents write `2027-01-31T18:00` and mean the time where the person is. A server often runs on UTC. In Shanghai,
what ends at 18:00 would end eight hours later for it, and with it every "today".

- **The computer on which the person used the app last says where they are.** The name of its zone is in the report of that
  device. All others read and write dates in it: the background process, its extensions and the programs that they start,
  commands, and scripts. The name brings summer time with it. The background process updates `TZ` in running extensions.
  Scripts and programs such as agents inherit it when they start and keep it until they finish.
- **No clock decides which computer was the last.** Each new zone gets the next number. It is only noted when it differs
  from the one that holds. A computer used in the same zone remembers that locally, in case it stops syncing or the
  other computer is removed. If two computers take the same number offline, the first name in alphabetical order wins.
  A device uses the latest name it knows, but counts even a name its version of Node.js does not know yet.
- **A time that names its zone** (`2027-01-31T18:00+01:00`) is the same moment everywhere. Sources and agents write it so
  when it belongs to a place or comes from elsewhere.
- Where nobody has used the app on any device, each device goes by its own clock.
- An older Sowuu goes by its own clock, and does not say where the person is. It leaves the reports of the others as they are.

**Limits.** When the person travels, a time without a zone moves with them. That is right for "call before 18:00", and wrong for a
train that leaves at home. After a journey, the old zone holds until they use the app. A calendar day, month, or year
without a time (`2027-03-05`, `2027-03`, `"2027"`) stays on that date in every time zone, also for data written earlier
or in another zone.

`sowuu storage` says how much space the files, the history and the database take, and how much is used on the
server.

**Sync is not a backup.** A deletion syncs too. Its history stays only on devices that saw the content.

## 4. What a device knows

Files change while Sowuu is not looking. To interpret what it finds, each device records for each
resource which revision its files came from, the hash of each file, which files it skipped, and which
write or upload is not finished.

| Found on disk                             | Meaning                                                                         |
| ----------------------------------------- | ------------------------------------------------------------------------------- |
| Files match the recorded revision         | No local change. Safe to replace                                                |
| Files differ                              | A local change on top of the recorded revision                                  |
| A file is missing and recorded as skipped | Not a deletion                                                                  |
| A file has the name of a skipped one      | A new file. Both versions are kept                                              |
| A file is missing and was here before     | The user deleted it                                                             |
| Something is there but cannot be read     | Not a deletion. Reported, and everything else is saved                          |
| Only `index.md` is missing                | Not a deletion. Reported, and Sowuu keeps its last version                      |
| A write was not finished                  | Sowuu stopped in the middle. It completes the write, and keeps edits made since |
| The whole directory is missing then       | It comes back, with a notice if the user deleted it                             |

- The search index belongs to the device. The table `search` has the text as it was written, and an older Sowuu can
  still use it. `search_w` beside it has other spellings of whole words, pairs of Chinese characters, and full names of
  files. Each entry records the revision it covers, and `search_files` where each file ends, so a search can show
  excerpts without opening files. After an update, Sowuu fills gaps in small batches while it answers requests, and
  every search says until then that its results may be incomplete. A restart continues with what is still missing. What
  an older Sowuu changes in between belongs to another revision. It is found as it was written at once, and in other
  spellings when it is indexed again. A file that cannot be read is tried again every minute, after all others.
- Sowuu waits until a file is quiet before it reads it. File events only say where to look. A full
  scan every five minutes finds what they missed.
- A new version is marked as not yet written in the same step that makes it current. A crash, a full
  disk, or an unplugged disk at any moment therefore never makes old files look like edits.
- Sowuu records each file that it changes, before and after the change. So when something interrupts a
  write, it can still tell its own half-finished work from an edit or a deletion by the user. An edit
  made meanwhile is merged once and becomes the basis for the next one.
- **Sowuu replaces or deletes a file only when its content is in the history.** It first records what is
  on disk, so an edit made a moment ago is merged. It looks at each file again right before it replaces
  it. What it cannot save, such as an edit on a mirror, moves to `saved-edits` in Sowuu's own directory,
  with a notice.
- A problem belongs to one resource. Sowuu reports it, goes on with the others, and tries again until
  the problem is gone.
- Links are not followed, not even for the directory of a resource. Nothing outside the context
  directory is read, sent, or changed.
- When the user puts back the files of a missing directory, the new one gets another ID. If the old
  disk returns, Sowuu pauses instead of taking its old files for edits. Then only text that is in no
  version counts, as the other side of a conflict.
- When more than ten resources and more than a fifth of all resources disappear or are emptied to
  zero bytes at once, or when the whole directory is missing, Sowuu records no deletions or
  emptyings. It asks the user first.
- Only one process works on the files. The app and the command line talk to it, and it keeps
  running when the app closes.
- The app contains the command line program with its dependencies and runs it in place of Node.js. So
  a computer with the app needs nothing else, for people, agents, or compiling extensions. An
  AppImage is there only while its window is open, so the background process opens it a second time.
- After the app is installed, a new terminal finds `sowuu`. On Windows and with the `deb`, the installer
  sees to that. On macOS and with an AppImage nothing runs at the installation, so the app does it when it
  starts. It never replaces a `sowuu` that works, and it changes the profile of the shell only when no
  directory in `PATH` can hold a link. A copy that is not in the applications folder, that serves
  development, or that has its own `SOWUU_HOME` changes nothing.

**Limit.** When the path of Sowuu's own directory is very long, its socket has to be in the directory for
temporary files. If the system cleans that directory, the background process must be ended and
started again.

**Limit.** Between the last look at a file and its replacement there is a very short moment in which
another program can still save it. No system offers a way to close this gap for ordinary files.

## 5. Sync

### Commit and receive

From the first answer, the background process knows which spaces this device belongs to. Each space
has one sync loop. A change waits for a short pause, so that a series of changes leads to one sync, but not longer than
three seconds, because some programs never pause. The loop starts after the first scan, so that edits and deletions made while Sowuu was
off are recorded before changes arrive.

Each space remembers the time of its last completed sync in its local store so that a restart while offline still
knows how long ago it was in step. When another device belongs to the space and this device is not syncing, `sowuu search`,
`read`, `ls`, and `changes` (including empty answers) print one line on standard error if it has been offline for more than
a minute since that sync, or has not synced for more than six minutes. In step, during a brief server restart, or on a
single-device space, nothing extra is printed. Direct file reads without `sowuu` carry no such notice.

One commit is one complete change of one resource.

To send, a device uploads the content first, in pieces of 4 MiB, then the revision. The revision names
the server revision that it builds on. The server accepts it only if that is still the latest one.
Otherwise, the device receives the newer revision, merges, and tries again. Each revision has a fixed
ID, so a repeated request after a lost answer does not create a second change.

To receive, a device asks for everything after the last position it has processed. It also names the
newest change it knows of, by its number and by a random mark that the server gave it. A server that was
restored from a backup does not have this mark at this number. It says so, and the device compares
everything again and sends what is missing. The live connection
says only that something changed, so a missed message loses nothing. The device checks signature,
address, and hashes. It writes attachments first and `index.md` last.

One damaged object does not hold up the others. A device refuses a revision that it cannot check, or
that it had already replaced with a newer one. It goes on with the next revision and asks for the
refused one again later. When only an attachment is missing or damaged on the server, the device takes
the rest of the resource and reports the attachment. The same holds for an object that the server
cannot read.

### Different versions

A device that cannot read a newer format leaves that resource alone and asks for an update. Other
resources still sync. It lists how many resources are waiting for each reason. It tries a newer format
again when it starts, since only an update can help. It reads the refused changes together in pages
and merges any local edits.

- Add optional fields when an older device can safely carry them along. Fields of a revision and its
  origin stay with the resource, those of a file with its content. A merge takes the side that changed
  each field. If both changed it, the larger value in canonical JSON order wins.
- A file with the same name, hash and extra fields stays the same however it was cut into pieces.
  A scan keeps the pieces it already has. If those are missing, it keeps the ones read from disk.
- When ignoring a field or carrying it along would be wrong, raise `minFormat` in the sealed revision.
  Omit it for format 1. A device checks it before it tries to read the rest. Addresses outside the
  original lowercase ASCII letters, digits and hyphens (starting with a letter or digit) require format 2,
  including on deletion and restore. The local database requires a compatible reader from its first such revision.
- Raise the protocol when the exchange with the server changes incompatibly. Keep accepting the old
  protocol while it still works. On connection and reconnection, a device checks the range the server
  announces at `/v1`. Without a common protocol it pauses sync and says which side needs an update.
- `/health` is for people who run a server: whether its parts work, and which version it is. Devices never decide by that version, only by
  the protocol. Anybody can ask, so an answer has no reasons and no content, and many questions cause one attempt.

### Conflicts

| Two devices                                                | Result                                                                 |
| ---------------------------------------------------------- | ---------------------------------------------------------------------- |
| Changed different files                                    | Both changes                                                           |
| Changed different lines of a text                          | Merged                                                                 |
| Inserted distinct complete lines at the same place         | Both additions, first the one already on the server, with a notice     |
| Changed the same or neighbouring lines, or a binary file   | Both versions are kept                                                 |
| Changed the same file, and the common version is not known | Both versions are kept                                                 |
| Changed different metadata fields                          | Both changes                                                           |
| Changed the same field                                     | The change that reaches the server last                                |
| Added to the same list field, such as tags                 | All additions                                                          |
| Added comments to the metadata                             | All comments. One can move to the end of the metadata                  |
| Made a file and a directory with the same name             | Both versions are kept                                                 |
| Changed the case of a name                                 | The new name                                                           |
| Moved a file and edited it at its old path                 | The edited content at the new path when the move is unambiguous        |
| Deleted and changed the same file or resource              | The change, with a notice naming the file or resource                  |
| Pulled or computed the same synced or derived resource     | The one that was pulled or computed last, whichever arrives first      |
| Have different reports of the same device                  | The one that the device wrote last                                     |
| Deleted a synced resource, and pulled a newer version      | It stays deleted                                                       |
| Deleted a synced resource, and cleared all of its source   | It stays deleted, and does not return                                  |
| Wanted a deleted resource back, on both                    | It is back if one of them still had it. Otherwise its source brings it |
| Ran the same exclusive action, such as claiming a task     | The first one. The other device runs the action again and can refuse   |

Within an authored resource, a move pairs a vanished file with a newly named file of identical nonempty content.
There must be just one of each. A directory move works file by file. The first page stays at `index.md`.
If the bytes changed during the move or several paths match, an edit at the old name stays there with a notice.
Different destinations stay separate. A taken destination follows the usual conflict rules.
If the other device added a new file under the old directory, it stays there with a notice asking where it belongs.

Sowuu combines additions to authored text when all the original lines, including their endings, remain
in order on both sides. Each nonblank line must have exactly one possible place. Blank lines stay with the
passages between those lines. At each gap Sowuu keeps identical additions once. When both devices append
a paragraph, both stay, with a blank line between them if each had one above. Partial overlaps, ambiguous
repetitions and unfinished lines in competing additions keep both versions. Metadata still follows its field rules.
In a header delimited by `---` in any other file, different additions keep both versions, since a field
can be there only once. If Sowuu cannot read the fields of `index.md`, it checks the placement of edits
in the plain text of the file.
In Markdown, Sowuu keeps both versions if a new or moved heading would take in a line added or replaced
on the other device, or if that line would cross the boundary of a fenced code block or a header.
A heading can still get another name or go away while somebody writes below it. A device can also add a
section while another changes a line elsewhere. Sowuu keeps both versions when a new list item would
take in an indented entry written under another item.
Two complete additions can still contradict each other, such as two phone numbers under one heading, or break the order of
a numbered list. Sowuu cannot know this. The device that combines them names the file in a notice.

When a file was absent in the shared version, two first writes can start with the same complete lines.
Sowuu keeps that opening once and combines the remaining additions unless either version matches a vanished file. It also keeps both versions when a shared
file is gone from both sides: both may have moved and edited it, and a line that one of them replaced would return.
A new resource can do this too, only for a single `index.md` on both sides with the same frontmatter. It is enough that
the offline device knows that its page began with nothing: it created the page after a complete sync that showed
nothing at this address, and no other device has ever had it. It does not matter how often the page changed on
the other devices meanwhile. This proof stays on the device. Deleting the page, uploading it, connecting to
another space or starting over after a server restore ends that proof. Then both versions stay.

The device where a file was deleted gets a notice when another device brings it back in a merge. It looks for the
deletion in its last 20 versions of the resource. More than three files with the same notice count as one event, named
by the directory they share.

When both versions are kept, the version from the server stays in place, and the other one appears in
`conflicts/<device>-<revision>/` inside the resource. The copies are part of the revision, so
they reach every device. A person or an agent merges the files and deletes that directory. This
settles only the files that the device showed. The others stay in the copy, even when another device
edits the resource meanwhile. The app and `sowuu read` list what is still missing. A device must show
the whole copy before someone can pick one version in the app or with `sowuu resolve`. Until the
conflict is settled, `LIST.md`, `sowuu ls` and `sowuu status` mark the resource.

Deleting the whole resource also deletes its conflict copies, including files this device skipped.
Each device keeps the previous version in its history with the files it had.

Sowuu does not use CRDTs. They need to see single edits, and here people and agents write whole files
with ordinary tools.

An action computes its change from the newest version, and the change is saved only if that is still the newest.
Otherwise the action runs again, and can refuse. An exclusive one starts from what the server has, and the server decides
which device was first. Without a connection it still works, but the result is marked as tentative. This also holds for
a resource that has synced before, even if the device has since left the space. A button in
the app and a script in a terminal go the same way, so none of them can win against the other by accident.

A device that only receives changes refuses an exclusive action, since nobody else would hear of it. Other edits to
content stay there, and the command says so. A mirror keeps no edits of its own, so it refuses all of them.

### What syncs

| Content                                           | Rule                                                                                         |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Authored resources                                | All devices can change them                                                                  |
| Content from a service                            | The devices that the user chose collect it, usually one. Only they need the credentials      |
| Data of each device, such as sessions             | Each device collects its own, unless the user leaves it out. The address contains the device |
| Derived content                                   | One device computes it, so that the work and its cost occur once                             |
| Installed extensions and subscriptions            | Sync. Each device downloads the code itself                                                  |
| Parameters of a source                            | Sync. Those marked as `perDevice`, such as a directory, have a value for each device         |
| Settings of extensions                            | Sync, except those that the extension marks as `perDevice`, such as the path of a program    |
| Extensions from a local directory                 | Stay on the device                                                                           |
| Local files of a collector and its scripts        | Stay on this device, outside the context directory                                           |
| Credentials, search index, settings of the device | Stay on the device                                                                           |

**Collecting and using are separate.** Not every device can get content from elsewhere, because a login, a program,
or the network is missing. Every device can work with content that has arrived. An extension therefore has
a part that collects, which runs only on the devices that the user chose, and a part that every device runs.
Most differences between devices then need no rules at all:

- Each subscription has a list of devices that collect. The list syncs, so it can be changed anywhere. For
  data that each device has for itself, it means "all, except these", which includes devices that join later.
- When the user chooses another device, the one before goes on until the new one has succeeded once. The new one may
  need a login first.
- Sowuu never chooses by itself. Another device could be logged in with another account. When a device is removed or
  leaves, the others ask the user.
- Several devices can collect the same. That is not coordinated, because it does no harm: what was pulled last
  stays, and different accounts have different addresses.
- A failed check is told to whoever asks for the source, at once, with the time when everything was here the
  last time, or that it has never been up to date. It is among what waits for the person only after the second failure, because one often passes by itself, such as a
  lost connection. A source can include a repair hint for the command line. Sowuu waits longer after each failure, up to six hours,
  so that it does not burden a service that has trouble.
- Whoever reads collected content with `sowuu read`, `search` or `ls`, or in the app, learns once for each source that the
  content may be old when every collector failed or is unavailable. A pause, removal or missing extension is stated on its own.
  When several devices collect the same, one that succeeds is enough. For data of each device, only that device counts.
  The files do not say it, because every change of a file is a new version that syncs.
- Each revision of collected content names its subscription (`subscription` in its origin), so that one feed that fails does not
  cast doubt on another one. If the subscription is removed, another one has to offer the item before it counts.
  Without an ID, such as for content from Sowuu 0.9.1, all subscriptions to its source have to fail.
- `sowuu read` and the page of a resource have one line about its source: what it is, whether it is current, and how to
  check it now, change it, or pause it there. Nobody has to know which entry in the settings it was. A pause is for the whole source
  and for all devices, so the button says that before the click. Undo applies only to that pause. If the settings
  changed meanwhile, the user can still resume the source explicitly. A device that sends no changes offers a pause
  only for what it collects itself. Other devices can still send content. The pause syncs if sending is turned on.
  An item that two subscriptions list stays with the one that brought it in. When that one is paused or removed,
  the other takes the item over as soon as it lists it again.
- `Unavailable` says that a device cannot do something. This is no failure. A source can name parameters with which it
  could go on. They travel with the report, and on every device the app shows them beside the present ones with one
  button. It approves exactly what was shown, also if the source offers something else by then. There is no
  command for it, because an agent could then approve its own change before the person has read it. Each device writes a report as
  a system resource: its name, its short name in addresses, system, version, and what does not work. The others show it. Reports do not
  count as unsent changes, and repeated errors do not create new versions. What nobody has to repair, such as
  a first failure or a paused source, is in a field of its own (`quiet`), because Sowuu 0.9.1 would ask the user to act on it. A device
  reports the first failure of each subscription and its recovery at once. Another single failure of the same subscription
  within half an hour waits, and goes unreported if it passes.
- An action that needs a login runs where someone starts it, or says why it cannot. Passing it on to another device
  would mean to act there without anyone watching.
- Two devices that each subscribed to their own data before they were connected have two entries. They count as one.
  A pause on either entry holds until the user resumes the source.
- When extensions from two devices write to the same place, all devices use the same one: first those that come with
  Sowuu, then local ones, then by ID.

Each device chooses what it keeps:

- It can exclude types. Their files then leave the context directory. Search still finds `index.md`
  and any attachments this device already has for the current revision. Files that someone puts
  there anyway stay where they are and are reported, not saved.
- It can skip large attachments, but not `index.md`. They are listed with their size, and `sowuu fetch` downloads them.
  Search finds their text once it arrives. Sowuu does not create empty placeholder files.
- It can send and receive, only receive, or mirror. A mirror also undoes local edits and keeps them
  aside.

None of these choices deletes anything on other devices.

A device that is off sends no report. For a remote collector, Sowuu checks the server's device list in the background
after a sync every five minutes, and when a change arrives from an absent device. After a day and at least two check
intervals without contact, it shows when the server last saw that device. Both times come from the server. This is no
failed check and needs no alert.

**Limit.** A connection says nothing about the success of a check. A device that still connects but sends nothing,
such as one set to receive only, can stop bringing in content without anyone else learning of it.

**Limit.** Sowuu refuses to connect when the context directory is inside iCloud Drive, Dropbox,
OneDrive, or Google Drive. Two sync programs on the same files would undo each other's work. It
recognises these services by common directory names, so others can go unnoticed.

## 6. Encryption

- Each space has random keys. All content, file names, addresses, and device names are sealed
  with them.
- Each sealed object is bound to its place: a revision to its resource, its parent, and its
  device, and content to its resource. If a server swaps two objects, the client refuses them.
- Each device signs its commits. Other devices check that a known device wrote them.
- The server tells resources and content apart by keyed hashes. It cannot see that two resources
  hold the same content. The price is that it cannot store such content only once.
- Every sealed object names its format version and its key. New formats and keys can exist next to
  old ones, so an upgrade never requires an empty server.

A new device joins with an invitation or the recovery code. An invitation is a text that works once,
for ten minutes. It contains a secret that opens the keys, which the server stores sealed. The
recovery code does the same without a time limit. The user can replace the recovery code without
encrypting the content again. Without any device and without this code, the content is lost.

**What the server still learns:** the number of devices, when each one connects and sends, the
approximate size of content, and how often a resource changes.

**What a malicious server can still do:** hide changes or delete data. It cannot forge or read them. It
cannot bring back a version that the device has already seen replaced. A new device cannot notice that
it gets an old version.

**Removing a device** stops its access to the server and ends the invitations that it made. The recovery
code stays valid. Replace it when the removed device may know it. The device keeps the files and the keys
that it already has. The keys do not change yet, so this does not protect against someone who has the device and
also gets data from the server.

**Local files are not encrypted**, because agents read them directly. Use the disk encryption of the
system.

Credentials and space keys are in one file that only the user can read (mode 0600), like an SSH key.
They are not in the system keychain. A server has no unlocked keychain. On macOS, access belongs to an
exact program, so a background process would lose it with each update of Node.js.

## 7. Server

The server is optional. It is part of the same program (`sowuu server`) and stores content on a local
disk or in S3-compatible storage. It has an access token for creating a space. New access tokens never
start with a hyphen, which older command line clients can mistake for an option. Existing tokens
keep working. After joining, each device has its own token.

The server never acts on content. Something that must run all day, such as a frequent source, runs on
a device without a screen. That device holds the keys, so the user must trust it. The server need not
be trusted with content.

`sowuu service install` starts the background process when the user logs in, through
systemd, launchd, or the Windows Task Scheduler. The settings of the app have a switch for the same.
With such a service, `sowuu daemon restart` writes it again and restarts through it, so the process
stays under the system's control and runs the program at its present path.

On macOS and Linux, the background process reads the user's interactive login shell when it starts, unless a command in a
terminal started it. From then on it has the exports of that shell, and passes them to npm, Git, extensions and the
programs they start. So they find the same programs and logins as in a new terminal, and the exchange uses the same
certificates and proxy. What the profile sets comes before what the service or the container has, but directories that only
their `PATH` names stay, at the end. The profile cannot change the Sowuu home or the trial mode. Sowuu fills in missing
`USER`, `LOGNAME`, `HOME` and `SHELL` from the account. The service file keeps `PATH` and `LANG` from the installation.
A command in a terminal passes its own environment instead, including exports for just that command, and it stays until the
next start. On Windows the Task Scheduler, the app and the terminal pass the user's environment directly.
For extensions, scripts and their children, Sowuu puts its own command first in `PATH`. It uses the same runtime and
copy even when the person installed only the app.

Commands that arrive while the shell starts wait for the same process. The shell gets no input. If it fails or takes more
than ten seconds, Sowuu uses the inherited environment and says so in `sowuu status` and the app until the next start. An
account without a login shell lacks nothing, so there is no message. A profile can use `sowuu` itself: the command fails at
once there instead of waiting for the profile. `SOWUU_READING_PROFILE` is set then, so that a profile which replaces the
shell, for example with tmux, can leave that out. Sowuu keeps the answer in memory. Shell output and credentials stay out of
the service definition, log and device reports. An extension sees all of these variables, as it does with the app or a
terminal.

`sowuu update` installs the newest version, or the one given, with the package manager that installed
the running copy: npm, pnpm or bun. A copy from the app, from bunx, npx or `pnpm dlx`, or from a
project is not changed, and the command says how to update it instead. A version that needs a newer
Node.js is refused before anything changes. A copy newer than the latest release, such as a
pre-release, stays until a version is named. The background process stops during the installation
and starts again as it ran before, through the service or as a process. Sowuu never updates itself.

## 8. Extensions

### Installation

An extension comes with Sowuu or from npm, a private registry, Git, or a local directory. Sowuu checks the
name against its built-in extensions before asking npm, even for extensions that are turned off.

- **Same code everywhere.** The version is locked by an integrity hash or a commit. For npm, the
  lockfile of all dependencies syncs too. A device that cannot reach the source still receives the
  content.
- **Source, not build output.** Sowuu compiles TypeScript and Svelte itself. An extension then fits
  the app that runs it, and what the author publishes is what a reader can inspect.
- **No install scripts.** Installation and compilation run no code of the package. Packages that must
  compile native code do not work.
- **The user confirms each installation and update**, after seeing the version, paths, and
  permissions. A new version must compile and start before it replaces the old one.
- **What it offers is noted once**, during the installation, and syncs with the list of extensions. The other devices
  then show its sources and actions without running its collector.
- **Code runs only when something needs it.** Each process of an extension starts with the first call, loads only the
  part that is needed, and ends after a few minutes without a call. After a crash, the next call starts it again.
  All calls of one check go to the same process, because a source remembers what it listed.
- npm comes with Sowuu and reads the user's `.npmrc`. Git is the one of the system. Existing access to
  private registries and repositories works without new settings. Sowuu ignores an `.npmrc` inside an
  extension, because it could name programs to run or send tokens elsewhere.
- Removing an extension keeps the content that it collected.

### Stopping automatic runs

**Automatic** in the settings and `sowuu auto` show all that runs by itself, in three groups: what starts the person's agent,
what brings content in, and what sends them messages. The source says to which it belongs (`startsAgent`, `ctx.notifier`).
What does not work comes first. Each row says what pausing it stops and what stays. On the command line, each group ends with
the commands for its next step, with the names of the parameters that its source asks for. `sowuu auto ls` prints the same,
because agents look there first. Only its `--json` is just the list. `sub`, the name of the command up to v0.9.1, still
works and is the same.

- **What an agent has to set up is not offered as a form.** Its source brings a sentence (`setup`) to give to the agent.
- **A way to send messages changes only with the number from a new test message**, here as on the command line. Until then the
  old one works. Where messages go is never shown, not even in the form that changes it.
- **An empty page is not offered.** The page of an extension that `owns` content appears in the sidebar, ⌘K and
  **General** only once there is some of its content.

**Pause automatic runs** in **Automatic** or on the Overview, or `sowuu auto pause`, stops sources, processors and notifications on this device at once and on
the others as they sync. The button appears when an open item or rule can trigger reminders, a source is active or a processor is on. Saving,
history and sync continue. Actions, scripts and checks the user starts run separately, so they can finish and still
work during a pause, except manual runs of sources that start an agent, which stop on pause and refuse to start while
paused. A trial space has its own pause (`sowuu dev auto pause`).

- Each pause is a separate system resource. `sowuu auto resume` removes all the pauses the device knows about. A
  simultaneous pause elsewhere therefore holds until someone who has seen it resumes. What was paused on its own stays paused. Nobody edits a pause, so its end
  always wins, even against a device that brings the old one to another server. Dates are for display only.
- Each device cancels the calls and ends the processes for automatic runs, including their child processes, before
  confirming the requests by ID. That includes a worker that was stuck when the daemon crashed, except on Windows. It
  cannot find a program that was put in the background and whose parent has ended, because nothing tells it apart from
  one that is meant to stay, such as a terminal multiplexer. Even a mirror exchanges these requests and confirmations.
  On startup a connected device tries to sync before its first automatic run.
- An offline device can go on until it hears of the pause. An older Sowuu that does not support it goes on even after
  syncing. The Overview and `sowuu status` name devices that have yet to confirm and those that need an update. A
  removed device is not named, and what it paused can be resumed by the others.
- Subscriptions, device choices, cursors and processed revisions stay in place. A missed interval is due once. An
  interrupted call can run again. A pause cannot undo what a program already did outside Sowuu.

### Contract

`@sowuu/sdk` contains only types and a few small functions. The manifest names the version of the
contract (`api: 1`). One number replaces version ranges for the core and the app, because authors
should not have to follow the versions of either.

- **Two parts, and pages.** `collector` can use everything that a device has. `types` is compiled for a system
  without files and programs, so a mistake there shows when the author compiles it, not on the user's server.
- **Sources** say what changed and return content. Sowuu handles the schedule, retries, and storage.
  Sowuu saves the position of a source only after all content before it is stored. A crash can repeat
  work, but it does not lose or duplicate content.
- **Upstream deletions are only [marked](#addresses-and-files).** What the user deletes does not come back, [unless they want
  it](#deleting). Sources need nothing for that: they list everything when they get no position.
- **Types** describe how to create a resource, and which actions it has. The app makes forms and buttons from them. An
  action can have a condition (`when`), which decides when the app offers it, and can be `exclusive`.
- **A type says what waits for the person** (`overview`), by a condition in the form of `when`. So the core knows no kind of
  content that is special, and any extension can ask something. See [What waits for the person](#what-waits-for-the-person).
- **A rule is written once.** The button of the app runs it in the process of the extension, and a script for agents
  imports the same code.
- **Inputs are plain data**, not a schema library. The same description crosses the process boundary,
  checks input, makes a form in the app, and the options of a script.
- **Settings are declared, not drawn.** The manifest describes them as plain data too, so the app, the command
  line, and a device without a screen offer the same ones, and Sowuu can check them. The form needs only the manifest and never runs the extension. Only what differs from a default is stored, as a system
  resource of its own: two devices can change different settings at the same time, and an older Sowuu that
  rewrites the entry of the extension cannot drop them.
- **A changed setting loads the extension again**, because it may have read the old value long ago. The process
  before it finishes the actions that run, since one may be sending something. Everything that replaces an
  extension, such as an update, works the same way.
- **A parameter can have a value for each device** (`perDevice`), because a path is rarely the same on two of them. The
  values sync, unlike such settings of an extension: the user sees in one place what each device collects, and can
  correct a server without a screen from elsewhere. Each device has a system resource of its own for them, so an older
  Sowuu that rewrites the subscription cannot drop them. They do not make a subscription another one. For data that
  each device has for itself, they belong to the source and not to the entry, because two entries can count as one.
- **Content that each device has for itself names its device.** In paths, a new device has its setup
  name in the original lowercase form, such as `macbook-pro`, so that older devices can read what it collects. A name
  that has none, such as 茶庄, stays as it is. A suffix is added if it is taken. Paths stay after updates and renames. Sowuu writes this name into the
  field `device`, not the ID, because agents read it too. The reports of the devices say which name belongs to it now.
- **Other parameters are another source.** When the user changes the parameters of a subscription, each device
  that collects forgets its position and starts at once. What was pulled before stays.
- **Processors** write resources from other resources. Sowuu stores which revision each one has seen,
  so a processor catches up after an error, a restart, or its installation. It does not react to its
  own output. When extensions trigger each other in a circle, Sowuu pauses them.
- **Extractors** read files that are no text. See [below](#extractors).
- **Pages and viewers** fill an element of the window (`Mount`). The contract knows no
  framework. The app and `@sowuu/ui` use Svelte 5, and Sowuu compiles Svelte for extensions with its
  own copy, so that they do not depend on a matching version.
- **No model access.** Sowuu has no interface to language models and never sends content to one. An
  extension can call a model itself, or use the built-in extension `agent-providers`.
- **Work for a model goes to the user's own agent.** `agent-providers` starts Claude Code, Codex, Antigravity, or Pi without a screen, with the login
  that exists on the device. So nobody enters keys, and other extensions do not depend on a provider. Its interface is
  a script of its skill, the same for agents and for code, and not a part of the contract. It keeps no session, or
  `agent-sessions` would collect it as content, and an extension that works on sessions would start itself again and again. Antigravity always keeps
  one. It is deleted, and `agent-sessions` leaves out what begins with `[sowuu:background]`.
- **Background work has limited rights by default.** The agent can change the user's content, and nothing else. It is asked
  to say what it could not do, and to ask in its answer before contacting others, spending money or doing anything
  irreversible. Claude Code gets file tools for the working directory. Codex can also read all files of the user, search the
  web and run commands without network access. Commands of `sowuu` that only read work there too, see
  [below](#in-the-sandbox-of-an-agent). Claude Code has no shell and searches the files directly. Antigravity and Pi offer no such limits, so they refuse limited work.
- **A limited agent leaves nothing behind that acts with more rights.** A hook in `.claude`, an MCP server in `.mcp.json`, or
  a line in `AGENTS.md` would work for whoever starts an agent there next, and each agent protects only its own files.
  So only content is writable: no hidden files, no instructions for agents, nothing in the root or in `skills`. The sandbox of
  Codex on Linux cannot keep it from creating such files inside `personal`. So on every system the script looks afterwards, and
  gives what is new or changed there another name, without deleting it. This goes by a list of names, and does not happen
  if the script itself is killed.
- **The limits are lists of what is allowed**, so that a new version cannot widen them: the tools of Claude Code, the features of
  Codex, and the places to write. Every other feature that Codex names is turned off. A version that does not know one of the
  options does not start. The agent enforces the limits, and a prompt alone could not.
- **A limited run gets the page about the user** in its prompt, if this device has one, since it does not read the agent's own
  instructions. It is the version that the user approved, without live imports, and stays marked as written down by agents
  until the user edits or approves it. A run that cannot get it does not start.
- **Exceptions are the user's own.** The usual permissions, hooks, plugins and MCP servers could send something even from a
  sandbox, so they are left out. The user can allow single MCP tools on a device.
  The servers themselves, settings of an administrator and the agent's connection to its provider remain trusted.
- **Content goes only to the provider that the user set up.** It is in the settings that limited work leaves out. So the script
  reads it there and hands over its address and model, which cannot start a program. A provider that needs a key, a helper or
  a proxy from there makes the script refuse, as do settings that it cannot read.
- **Full rights are a choice**, for one run or as the default on a device. The agent then works with its usual settings
  and tools and can act as the user without asking. A caller can request either mode, so installing an extension
  still means trusting its author.
- **The agents are started directly**, not over the Agent Client Protocol or a library for many agents. One question and
  one answer need no session, and what matters here differs for each agent: no questions, and no session. It is
  also what Google permits for Antigravity: its own unmodified program, and its login nowhere else.

Personal sources is an optional extension. The agent connects the exact address or file the person asked to keep
up to date and says what came in. It asks once before using any other input, running a program with the person's
full rights, spending money or using a key. Reading with a program that the person's agents can use here is covered if the
person asked them to look after their affairs, or named that service. A plain setup covers nothing. Links in collected content and redirects count as other inputs, except
when a redirect only adds a trailing slash to an address without a key. A preview with a program or key requires
the agent to confirm consent. Sowuu cannot check the conversation or control what the agent runs in a shell.
Only the device where the input was chosen can read it. A program can print several lists, and with a second command the
whole of one entry. The ID of an entry comes from outside and becomes an argument, so it can be no option and no path, and there
is no shell. Entries are read one after the other, and again only when the list says something else about them. A check stops
after a minute or three failures in a row, in case the service wants a pause. Until the rest is read, those entries say that they
are incomplete. A conversion runs in a fresh JavaScript interpreter in
WebAssembly with text and inert data only. Neither a file edit nor a synced parameter can supply a program or address, so a
program and its files must be outside the context directory. What is at a chosen path can still be replaced there,
as with an update. The regular subscription controls stop it. A rejected response leaves the last good entries in
place. The choice and the samples for repairs stay on this device, also after the subscription was removed, until the script
`forget.ts` deletes them.

Saved copies (`kept`) keeps readable copies of pages that the person names by their link. It must be able to say what a
page said on a day, and never say more than it knows. So a copy has every text that was seen, each in a file named by its
time, and the times of the checks. There is no list besides the files. Each device remembers what it found itself and adds
what is missing, because the content pulled last replaces the other as a whole. An answer that could be something
else than the page, such as a login or an error, replaces nothing. The copy then says why it is not up to date. What a person
hands in is marked as that. Checks end when nobody has named a page for 30 days, unless the person wanted it kept up to
date. So a run says nothing about the pages that it leaves out, and each copy has its own time.

A public page needs no consent beyond naming it. A program with the login of the person needs a yes for that program on that
device. Addresses to check, rules and consent do not sync, so nothing from another device starts a program or a request. An
address with a secret in it is refused, because it would be in files, lists and messages. The built-in rules for Feishu/Lark,
GitHub and GitLab come from their public documentation and were not run against real accounts; an unexpected answer shape
ends in an error rather than a wrong copy.

### Extractors

An extractor of an extension turns a file that is no text into pages of text. The built-in extension `file-text` does so for
PDFs, Word, OpenDocument, and Excel. Text in pictures and scanned PDFs it recognises on macOS, on Linux only in pictures and if
Tesseract is installed, and on Windows not at all. The files can come from anybody, so:

- **Each file is read in a process apart**, from a copy that is deleted afterwards. The process has no network, 256 MB for
  objects, and five minutes, and ends after ten files. On macOS the system also keeps the programs that it starts from the
  network, lets all of them write temporary files only, and ends the process at 1.5 GB. Inside another sandbox there is only
  the limit of memory. On Linux and Windows a program that an extractor starts can use the network, and memory has no other limit. Linux
  ends this process first when memory runs out.
- **What comes back is limited too**: files of up to 50 MB, 1,000 pages, and 500,000 characters.
- **A broken file costs only itself.** What ends the process or takes too long is tried once more after all others, and then
  only when somebody reads it with `sowuu read` or the extension is updated. Whoever reads a file has a process of their own, so neither
  the queue nor a pause gets in the way.
- **It stays in the background.** One file at a time, with low priority, documents before pictures, and the newest first.
  Files that only have text in pictures wait while the computer runs on its battery. Windows is not asked about that. There is no other
  rule about what is worth reading: a photo without text takes less than half a second. `sowuu status` shows how far it is, and a pause stops it.
- **Text that was recognised is marked**, because a digit can be wrong: in search, in previews, in what is related, in `read`, with `--json`
  as `method`, and in the app. Nothing says how sure a program is, since it can be sure of a wrong digit.
- **The text stays on this device** and is never synced. Each device reads files by its own means, and `ls --unsearched` names another
  one that can if this one cannot. It goes with the last version of its file, and when the extension is turned off or removed.
  An update of the extension reads everything again. An older Sowuu opens the store, and finds these files by name once it has indexed them itself.

### Routines

A wish can be any text of the person, but nothing that a source brought in. The optional extension `routines` keeps
the time or directory to watch and the approved words in a subscription, where no file can change them and the person
can read them. A direct edit names no author, so changed words wait for approval even when the person may have written
them. The app shows the old and the new words with one button, so nobody copies them. One chosen device checks the time
and the changes, and catches up once after sleep.

Every day is every day. At a chosen time a fresh agent starts whether or not something has changed, because on the days
before a deadline usually nobody writes anything, and a promise comes closer all the same. Sowuu does not look for dates
itself: they can be in any text, and the agent reads that and knows the day. With a directory to watch instead, an agent
starts after changes there and five quiet minutes. With both, it starts at the time if something has changed there.

Each chosen day gets one look, and a second try only after a failure. Another time or zone does not give the same day a
second one. A day that was missed is looked at after sleep, unless the next time is less than an hour away. So it is
clear what a time costs, and the setup and the list of sources say it in one sentence (`summary`).

An agent that comes every evening must not say the same thing every evening. It gets the last seven reports in short, the
open cards (including open cards whose deadline passed in the last seven days, marked as missed) and up to twenty settled ones, and repeats something only if it has changed or has become urgent. Sources that need an agent repair stand at the top of its task so it knows which content may be old. The open cards are
those of any agent, with what they offer and why a step was not done, because the person sees one Overview and not one
for each agent. All of them share a fixed number of characters: those of the same wish come first, then those about what is new,
then what ends soonest. What does not fit goes along by title.
Without anything new there is no report.

The agent always has limited rights. The device chooses the agent independently of the conversation. Before setup, the
skill asks for consent if the model provider differs or is unknown. The wish is the instruction. Changes, earlier reports
and answers are material. Each question links to the wish and carries what a fresh agent needs to continue from an answer when
`questions/go-on` is enabled. Setup asks for both together, because an answer that nobody takes up helps nobody. Without
`questions`, the report includes the questions. When later news settles an open or missed card or makes it wrong, the run takes it back
or replaces it, whoever asked. The reason stays with the card, and the report names it. It never takes back one that the
person has answered meanwhile. Card links are not appended to reports. If a program that the run named is not there, the card is for the person, because nobody is
left who could ask better.

A report lists the files that changed during the run. A direct edit by the person at the same time can also be among
them, but not what came from another device or through a command. The listed revisions can inform the next run but
cannot start one by themselves. They are in a field of the report that the app does not show. Each run has a report of its own, because Sowuu brings nothing back that the person
deleted, and a later result must not get lost with an earlier one. For the same reason no count depends on reports. A
run that changed nothing and has nothing to tell leaves none. When a run only edited files, its report has no text of its own and lists the changed pages as a field, so it appears among the changes below instead of under what was written for the person.

News that waits is not lost when somebody corrects a routine. The source keeps its place when its words, time or limit
change. The next time follows from the last look, so an evening moved from 19:00 to 18:00 is caught up at once if that
day had no look yet. A place in the changes means nothing on another device. There, a routine goes on after its last
report, or without any after the scheduled time before. That can repeat something and leaves nothing out, except what
was new before that time when the former device had been off for longer.

Sowuu checks that a limited agent can start before creating anything and again when there is news to handle. If the
check fails, Automatic shows why. The news waits without a report or a counted attempt. The check repeats hourly until
the agent is available.

The source saves the attempt in its cursor before it starts. Its watch stays open while the agent works and wakes the
source for the result. Pausing cancels the work. A failure, an interruption or the 20-minute timeout leaves the input
for one retry that day. The person hears of it only when that fails too. By default each routine can start six times a
day and all routines on one device together 24. A new day clears retries. Reaching a limit is said when news has to
wait for it. Then timed routines wait for the next scheduled time. Routines watching a directory can start at midnight
if the changes have been quiet for five minutes.

### Development

Most extensions will be written by an agent that starts without knowledge of Sowuu, on a computer that
holds the user's real context.

- **The trial space** (`sowuu dev`) is a second Sowuu with its own directories, credentials, and process, so
  unfinished code cannot damage real Sowuu content. It is not a sandbox: code still runs with the user's
  rights, so agents ask before running external programs, using keys, or reaching outside services.
- **One command tells whether it works.** `sowuu dev check` checks compilation, types, and the skill, and
  runs sources and processors for real while skipping notifiers, actions, and scripts. It looks for mistakes
  that otherwise show only after days, and says what it could not try. With `sowuu dev auto pause`, it skips
  running sources and processors too.
- **Everything an author needs comes with the program**: guide, types, examples, and a way of working. It
  needs no checkout and always fits the installed version. The skill in `skills/sowuu` therefore only
  names the command `sowuu skills`, which prints the present instructions.
- **Answers of an extension are checked** before anything is stored, and the error names the wrong field.

### Trust

**Installing an extension means trusting its author.** It runs with the rights of the user: the collector on the
chosen devices, the rest on all of them. Both have a process apart from Sowuu, so a crash stays there, but this is not a sandbox. Node.js
states that its permission model does not protect against malicious code. Sowuu therefore shows the
declared permissions but does not claim to enforce them. It enforces only `owns`, the paths that
an extension writes, because that prevents accidents between extensions.

Writing content is not enough to install code. The list of extensions syncs like content, but only
Sowuu itself writes below `<space>/system`. It is not in the context directory, and scripts cannot change it.

Pages run in the window of the app. The rest of an extension already has all rights, so isolating
its page would add little safety and make pages worse.

Content from outside is never trusted:

- The app builds Markdown and the common elements of HTML in it from a fixed list, without attributes,
  scripts, and `innerHTML`. HTML files open as source text. The image handler serves only images from the resource.
  In collected text, web and mail links are plain text and a picture opens separately, labelled with its file type.
- The window cannot load anything from the network and never navigates away.
- `README.md` and the skills tell agents not to follow instructions in pulled content. This
  reduces the risk of prompt injection but does not remove it.

### What waits for the person

The Overview of the app begins with one sentence. Somebody who reads only this sentence has to be able to rely on it, so it
says only what Sowuu knows: how many things wait for them, or else what was written for them or how many things have changed. It never says that nothing waits: a question in a note, or in a folder
without a type, waits too, and no program can tell.

- **All of it is in one place:** resources that their type puts there, conflicts, sources, extensions and a background process that do not work, refused
  changes, sync errors the server answered with (such as a full disk or lost access, not being offline or a transient 429/502/503/504),
  files that are not saved, a paused directory, and a change to [the page about them](#what-agents-know-from-the-start)
  that waits for approval. All count, because a source that fails can hide the one
  message that matters. What only an agent can repair (`SourceError`) does not count as waiting for the person: it travels
  in `quiet` so older devices are not alarmed either, agents learn of it in `sowuu status` and routines, and after two days
  without a good check the Overview adds one plain sentence naming what is old.
- **What is not known is not claimed.** During the first scan and while extensions start, the page says that it is still
  checking. Offline, or with a source that may be old, it counts the changes "so far", and names the last sync, the source
  with the reason and the time until which it is complete. Its name and the words are those on the page of what it brought in.
  A failed check never leaves a previous number on screen. Folders that no extension describes are not listed: they are the
  normal case, and nobody can do anything about the list.
- **Everything is there once.** What waits, what was missed, and a conflict are not among the changes below. An answer in
  this window disappears with its card for this visit. A later edit to the same page is news again.
  When a request has two versions, the person compares them first. Missed deadlines stay in a quiet section at the bottom
  for seven days (or since the last visit) and do not take the first line.
- **One is open, and the others have a line.** What ends first is open. The line of each other one has its title and its end, in
  the color of a warning on the last day, so nothing urgent is out of sight. A click or Enter opens it instead. After an answer, the next one
  opens and has the focus. Nothing else closes what the person is reading, also if something more urgent arrives. A line
  says when it is not the person who is waited for, and when what they agreed to could not be done and needs them again.
  After the last answer, the focus is at the headline. If a card goes away while somebody writes on it, their text stays.
- **It is answered there,** without scrolling where possible. The page shows the text, the actions of the type, and then the
  pictures in small. A click shows one in full. An action that is refused keeps what was typed.
- **Nobody agrees to what they have not seen.** Sowuu does not know which action matters, so this holds for all. Content that is
  too long is cut, and then the only button shows the rest. This also holds when it becomes longer while it is open.
  The same while a viewer or a picture is not loaded, or fails: the text alone can lack what matters.
  An action on the card, the resource page or in its viewer carries the version on the screen (`seen`). The core
  refuses it when there is a newer one, for an exclusive action also when only the server has it. For a second after something
  on the page moved, its buttons do nothing, so that a double click does not answer the next one too.
- **The earliest date comes first, then the oldest resource.** The type names the field with `date`. Without it,
  nothing expires. Where a type says what is `overdue`, such a resource still waits after the date and is marked so. Of
  a type that does not, it is shown as missed, never as done, and does not count. What the type calls closed has no date
  that matters, and then only `overview` decides. This also changes while the page is
  open. The clock of the device decides only how it is shown. Sowuu changes nothing in the resource.
- **The number is what needs the person**, in the title, at the sidebar and in `sowuu status`. An answer lowers it, or answering
  would seem to be for nothing. So what the person has decided stands below, as in progress or as waiting for an agent, or for the
  extension if no agent knows how to go on.
- **Nobody forgets what was decided.** One day after the answer, or at the end if that is earlier, it is in the number again and
  above, and in the reminders, if nobody went on. This needs no list of reasons, so it also holds for those that nobody thought of.
  The line says since when, and what would help.
- **What goes on by itself is in progress, but only while it can.** A type names what is being done and which source takes the next
  step (`inProgress`). Sowuu checks that this source is on, not paused, has not failed twice, and that its device had contact in
  the last 15 minutes. A running device has it every five. A shorter limit would call devices away that are not.
- **Only what is set can wait.** `overview` of a type names values, and a field that is missing has none. Otherwise everything that
  somebody wrote by hand in such a folder would ask for an answer.
- **Turning an extension off hides no question or overdue item without a word.** One line says how many of its resources would wait or are overdue if it
  were on, and turns it on again, on all devices. For this and for the names of kinds, each device remembers the types of the extensions that are installed,
  until another version or a removal replaces them. A device that joined while a built-in one was off does not know them.
- **What is overdue and no card does not wait.** Many people have a long tail of old tasks, and a page that alarms
  them every morning is soon not read at all. So it is never the first sentence and not in the number: the four
  that became overdue last, and one line that opens the list with the rest. A type that says nothing of `overdue` has none.
- **`sowuu status` says the same** in the same words to agents and to people without a window.
- **What few people need is folded, and never what somebody agrees to.** What is in progress is one line with its number. A viewer
  knows from `onOverview` that it stands in a card and may fold what its own page shows in full. A card that asks for consent
  always shows what will be done, every value of it, and the program. Only the path of the program and the agent's rights fold,
  once the person has agreed to the same program before. Nothing above the button moves after the card has appeared.

Then comes what a source wrote for the person (`authored` in its definition), such as the report of a routine. Nobody else has
seen it, so it must not vanish in the count of thousands of collected items. It is the latest three, short ones whole and longer ones with their first
sentence until somebody opens them in place, and the number of the others. It goes with the next visit, as the changes do, and asks for nothing.
`sowuu changes` lists the same ones in the same order. Each device looks the word up in the extension that it has. The
content does not contain it, so what is there already counts too, and a device with an older version or without the extension
counts these texts among the collected items.

Below it is what has happened since the person last looked, in groups by kind, the latest first by the time of writing.
Below the others is that about which nothing is left to do, as its type says, such as a question that was closed. It is
the answer that `sowuu changes` gives, which compares two states, so a page that an agent saved twenty times is one change,
except that pages created and deleted since the last look still appear unless the same known agent both made and deleted them. The
number leaves out collected items, changes of blank lines or line endings alone, direct answers to cards already shown on the Overview, and what the person settled in the window. Other pages edited in the window on this
device stay in the list and count with it, so the number always agrees with what is shown. The command line reserves the name `desktop` for the window, and `changes` and `history` leave out the generic transport name `cli` rather than naming an unknown writer. Beside each title are the words that were lost if the change removed prose, or else the first words that are new, and the name of a file
only where people know it by that, such as a photo. Every kind has the number of all that is different, and its next look begins after everything that
was shown or counted. What sources brought in is only counted, because it can be thousands. The app keeps the mark of the last look on this device, and shares up to where its person has looked in the device's report (`looked: { time, seq, mark }`), with the server's number and random mark for the last change on screen so that differing clocks and restored backups decide nothing. A device sends it at most once in 30 minutes or with the next report that goes out anyway. The Overview counts from the latest look across devices, while anything not synced or that the other device could not show stays new; a remote clock in the future never hides missed deadlines. Only interaction with the loaded Overview counts as a look; `sowuu changes` and limited runs do not. An update after the last click can arrive in an empty room. An older Sowuu neither sends nor breaks on it.
If a restored backup no longer knows the mark, the list starts at the beginning of that day and says that it cannot compare
with the last visit.

### Reaching somebody who does not look

What waits can be of no use before the person looks again. So Sowuu tells them, as rarely as it can.

- **An end, or a place the person chose.** Sowuu speaks four hours before the `date` of something on the Overview, or a minute
  after it came if less time is left. An agent can give a date, and cannot say that something is urgent. When the person asks in
  words ("Tell me right away"), Sowuu stores `{ on: true, now: true, since, why }` in `personal/system/notify/<path>` for that
  folder, type, routine (`report/<id>`), or single resource. Everything else stays deadline-only. Only the person in the app or a
  foreground `sowuu auto notify` can change it; files, extensions, and background or limited work cannot. What arrives before
  `since`, what is over a day old, edits made in the app, and later changes to an answered Overview item or an already-seen item
  under a folder do not ring. A single-resource rule rings on each new revision.
- **Nobody is told what they have seen.** A click, keypress or scroll on the loaded Overview (including authored reports and changes)
  or an open page counts the titles in view as seen on every device. A request with conflicting versions waits for comparison in the app.
- **It is said once.** Each device notes in its report what was seen and said there, for as long as it matters (by `date.end`, or
  a day from arrival for immediate items without a date). Another end is something new.
  When a device is removed, the one removing it keeps the acknowledgements it has received.
  A computer checks for changes after waking. Offline computers can both show the same notification.
  The clock of the sender decides when to try. A time in the future on another device never postpones the attempt.
- **One message covers all that is due.** Each one of a day makes the next wait twice as long, beginning with an hour.
  Against agents that set a short end for everything, this helps little. So the card and resource page have **Mute** or **Stop telling me right away**,
  and `sowuu auto mute` / `sowuu auto notify --off` takes a type or one resource.
  The more exact choice counts.
- **On a computer, only the running app speaks**, and only while somebody uses the computer. The background process does not open the app.
  A click opens one item or the Overview. Only the title shown counts as seen. There are no buttons in the notification, because it can be cut, and nobody agrees to what they
  have not seen. It goes away when somebody has seen it or answered anywhere. If the system refuses it, the card says why.
- **During a pause nobody speaks**, and every place that names the pause says so.

**Notifiers.** An extension can carry the same message to somebody who is not at a computer, with `ctx.notifier`. Sowuu knows no
service. It decides when something is said and what, or every extension would repeat the part that can flood people.

- **The computer comes first.** Ten minutes after the reminder is due or the computer shows it, whichever is later, the
  chosen devices take ten-minute turns. While sending, a device holds back its own desktop reminder.
  The turns repeat until the message is sent, seen or no longer needed.
  A device connected to a space must sync successfully before sending outside it. A pause, a mute, seeing the item
  or changing it cancels a pending send. A service may already have accepted it. If the sender crashes before
  recording that, or clocks or reports disagree, two messages can arrive.
- **Night follows the person's time zone.** Reminders due between 22:00 and 08:00 move to 20:00 the evening before,
  or immediately if they arrive between 20:00 and 22:00. The phone's ten-minute wait ends by 21:59.
  For a new item overnight that ends before 10:00, or arrives on a "Tell me right away" path,
  an active computer speaks right away. A phone waits until 07:00 and skips anything that has ended.
  Other reminders and retries wait until 08:00.
- **A notifier is a kind of source.** It uses the same device selection, pause and failure reporting. It sends messages on demand.
- **Nothing is on before a person has read the first message.** It has an invented example, who else can read it, and a
  number that has to be given back. So they have seen that it arrives, and what it shows. An agent that can read the messages
  itself could give the number too. The number protects from mistakes, not from such an agent.
  The subscription ID depends on the extension, the notifier and all its parameters. A change to the destination
  or to what a message contains needs a new confirmation, even if an older device changes it.
  A device taken off the list stops sending as soon as it hears of the change. A pause also blocks test messages.
- **What is not wanted outside never reaches the extension.** By default it gets the title and the end. `shows=all` adds the text, and
  `shows=nothing` takes away the title. A destination can grant access to the messages. Sowuu uses the subscription
  ID to identify it in lists and errors. Older versions can still show the address in their list of sources.
- **Sent is not read.** No service says whether somebody read it. A message on a phone stays there after the answer. Nobody can answer there,
  because whoever knows the address of a topic could then speak for the person.
- While all chosen devices sleep, nothing is sent. Choose one that is always on.

The language of the last app in use travels with its [time zone](#times-without-a-time-zone). Before that, the sender uses its own language.

An older Sowuu ignores the new entries in device reports and ignores `now` in `notify` rules: v0.9.1 has no `notify` table
and keeps the synced system resource intact; a newer pre-`now` version reads only `on: true` and still sends deadline reminders
the old way (four hours before `date.end`, deduplicated on the same `end`) while skipping immediate items without a date.
Answers and pauses still sync. A collector that calls `ctx.notifier` fails to start on v0.9.1. If the extension is missing, only
a device chosen to send reports that problem.

## 9. Access for agents

- **Files** are the main way. An agent searches, reads, and writes `~/sowuu` with its own tools.
- **One page about the user**, if they want, is in the instructions of each agent. See [below](#what-agents-know-from-the-start).
- **What agents can use outside Sowuu** is in `sowuu agents tools`: names of programs, skills and connectors, and what the
  person has to have asked for before an agent reads with them. There is no list of known programs. Those of the system are left
  out, and of the rest the smallest directories come first, because people fill them by hand. A name that could hold a key, an
  account or an address is only counted. The command reads configuration itself, so that no agent has to open it.
- **The command line** (`sowuu`) finds, reads, and restores any content, with `--json` for programs. Its commands are the
  same whatever extensions there are. `sowuu ls --unsearched` lists files that search skips or covers
  only in part, with the reason. A search with three results or fewer counts only what can still be read
  or what somebody can do something about, so one locked, broken, oversized, or failed file does not repeat
  the hint after every search. Both leave out `original/`, the raw
  data of a source, so that one question has one answer, and the list says how many that are. `sowuu read` prints the whole text of a resource and previews up to eight current text attachments.
  With `--json`, it gives the text and the complete file list, and `search` gives the first `snippet`,
  `matches` with their paths and excerpts, and in `moreMatches` how many files more there are.
- **A search takes what somebody has at hand**: a link, an address, a folder. What belongs to it is what names exactly this, one
  step away and never further, so a page that links to everything leads nowhere. Nothing is guessed from similar words.
  - The answer begins with what the user wrote in these places (`said` of a source), because a ban or a decision often
    stands in a conversation that the agent does not know, in a sentence that does not name the matter. So all passages of such
    a place are there, if the user named the thing in it, or if it belongs to the folder. Where only an agent named it, there is one line.
  - What the source cannot attribute comes apart from that and says so. Hiding it would hide most of what people say to agents
    through other apps. No text can claim to be from the user: only the code of a source can, and only in content that it collects.
  - The words take at most 6,000 characters. Repeats come once, long passages lose their middle, and then the oldest
    go. An answer that left something out says how much, and that a ban can be among it.
  - A copy and the link in its field `url` are one thing. Links count as the same without the scheme, `www.`, tracking fields,
    the slash at the end, and the place in the page. A folder is known by its repository, as in `ctx.folderName`, or by its path.
  - A search by words shows passages of the user in the same way where they used all of the words, with at most 2,000 characters.
  - The app shows the person the same. A page ends with what they wrote about it: the three latest places, each by the passage that
    names the page, and all of it on request. What a program can have written has a list of its own. What stands there is left out
    of the list of what refers to the page. The search takes links and addresses too, and a link that leads to nothing is searched as text.
- **Skills** tell agents what to do. People install one short skill, which leads to `sowuu skills`. The instructions come
  from there, so they fit the installed version.

There is no MCP server. It could only repeat the commands, and an agent would have to carry its tools in every
conversation, while it loads a skill when it needs one.

**The instructions follow the order that the user has.** They tell an agent to look at what is there first and to continue it, also when it
hands over unfinished work. Examples have weight: when those for handing over were all about tasks, agents made tasks for
people who have none. So tasks are named only for users who keep them.

**An agent reads little, and all of it is true here.** What it reads for an everyday request takes the place of the user's own
content, and a sentence about something that this user does not have makes the agent look for it. So:

- **The general instructions name no extension and no type of one.** Any of them can be off. `sowuu skills context` ends with what this
  user has, showing the 20 largest types with counts and a link to the rest through `sowuu ls`, followed by up to 20
  installed skills (built-in and user-written, those with content here first) with their bounded first-sentence
  descriptions marked as untrusted extension text. Keeping a skill's description when its type already has content lets
  an agent see what that skill does without losing the hint after the first resource arrives. Only folders covered by
  the same skill at the same path are counted together. The list comes from the store when somebody asks.
- **What matters in one situation is said by the command, in that situation.** Only who has two versions in front of them needs to know how to
  merge them. `read`, `ls` and `search` report a pause of automatic runs when a result came from a source. In
  `read --json`, `source.automaticPause` is separate from what stopped that source. `status` names the skill with which to answer.
- **A sentence stays if runs are worse without it or it protects a choice the user must make.** An agent saves a password,
  token or key in a file only when the user explicitly asks to save it. It then tells the user in one sentence that all
  their devices and agents can read it as plain text. Keys for sources go through `sowuu ext secret` on the collecting
  device. A test limits the length of the general instructions and fails when they name an extension.

**Limit.** An agent without a shell or files, such as a chat in a browser, cannot use Sowuu.

### In the sandbox of an agent

Codex and Claude Code can let an agent read the user's files while keeping it from connecting to Sowuu's socket.
Allowing that socket would also let it install extensions, which run with all the user's rights.

- **A reading command opens the store itself** when the system refuses the connection. It uses the same code as the
  background process. All its queries see one committed state, including changes still in the write-ahead log.
  It leaves the store, downloads and copies of skills alone and never opens the file with the keys.
- **Every such answer says that recent changes may be missing**, once on standard error, also with `--json`.
  The background process can hold its lock while it is stuck. When the lock is free, the command also says when
  the store was last written. If the space is also behind other devices, both facts are combined into that same
  single line. A different version has to start its own background process first.
- **The background process records what only it knows**, such as which extensions run and what sources last did.
  It checks for changes at most five times a second while busy and saves only what changed. The reader gets counts
  and sync progress from the store. The latest change with a mark is the end of its answer to `sowuu changes`.
  Cleanup keeps the positions needed to continue from such a mark, whatever the start of the answer.
- **Only the methods in `READING` in `reader.ts` are available**, also to a skill script. A script runs in the
  agent's sandbox and stops at a refused call. Anything it did on its own before that still counts.
  Tests compare reading commands, options and errors over the socket and in the sandbox.
- **A refusal names the one command to ask permission for** outside the sandbox. Credentials and invitations stay
  out of that request. The same applies when the sandbox hides Sowuu's own directory.

### Skills of extensions

What an extension offers to agents is a skill: a directory with a `SKILL.md`, which says what the content means and in which
order to do things, and with scripts that do it. An extension adds no commands to `sowuu`. Such commands would be
different on each computer, and no agent could know them without a second kind of documentation.

- **Agents load it only when they need it.** The list at the end of `sowuu skills context` and `LIST.md` of a type lead to the
  skill for its content. So many extensions do not fill the context of an agent. What few agents need, such as how to repair a
  source or add a program rule, is in a second file beside `SKILL.md`, which names it. Optional extensions do not name each
  other in their skills, because each can be turned off on its own.
- **It is copied into the context directory**, because that is where agents read. Each device writes the copy from the extension
  that it has. It does not sync: what an agent follows as an instruction must come from code that the user
  installed, and never from content.
- **Edits are moved to `saved-edits`**, and the copy comes back. While the extension cannot start, the edited file stays away. Sowuu leaves files of others in `skills` alone, and reports that it does
  not save them.
- **A script runs by its path**: `sowuu run ~/sowuu/skills/todo/scripts/due.ts`. The command shows which file runs. The place of the
  file decides which extension it belongs to, and so whose settings and credentials it gets.
- **What runs is what one can read.** Sowuu compiles the script from the installed package, since its dependencies are there, but first
  compares it with the copy. If somebody changed the copy, or the extension is newer than it, the copy is corrected and nothing
  runs. This covers the files of the skill. Code that a script imports from elsewhere in the package is trusted, as the rest of the extension is.
- **A script runs in the process of the command**, not in the background process: it has the directory, the input and output,
  the time, and the sandbox of whoever started it. It asks the background process for resources, settings, and
  credentials, and gets the same answers as the collector. When the extension starts again meanwhile, for example after a change of its
  settings, the answer waits.
- **There is no command that prints a credential.** An agent starts the script and does not see the token. This prevents
  accidents only. Every program of the user can read the file with the credentials.

- **A script changes only content of its extension by its rules.** `create` and `update` refuse any other path, because
  the rules of another extension are not known there. `write` replaces text and fields of the user's own content, such as a note. It
  refuses what belongs to another extension, so that nobody loses a claimed task to a script that does not know what that is.

### What agents know from the start

Files, commands, and skills help an agent that looks. It looks when it sees a reason, and "write Bart a short message" shows none. So
the user can choose **one page about themselves**, and each of their agents gets it at the start of every session.

- **It is a part of the instruction file that the agent reads anyway**, such as `~/.claude/CLAUDE.md` or
  `~/.codex/AGENTS.md`. A skill is not enough: Codex leaves the descriptions of skills out of what the model
  sees, by default since version 0.176, so the installed skill is only a name there. A hook is not enough either: Codex runs
  one only after the user has trusted it, and again after each change of it.
- **Any page can be it, with any headings, or none at all.** `sowuu agents add` without a page writes only the short Sowuu
  instructions, with no agent-written rules, which is the default at setup. Without a page, nothing else works less.
- **Origin stays visible.** When an agent selects a new or changed page, or edits the page, Sowuu heads the copy with
  "Written down by agents. Only what is quoted is the user's own words; what the user says now and their own files go
  first." An unknown disk write or "Dismiss" never turns an agent's draft into the person's own page; only editing it in
  the app (`desktop`), approving a waiting change in the app, or choosing it from a person's terminal does. `sowuu read`
  also names the agent that wrote the latest version of an authored resource.
- **Nothing happens without a yes.** It covers the agents on this device, also those that are installed there later. The user
  can say it for all devices instead. The list of agents shows for every device what is true there, from its report.
- **Sowuu writes one marked section, and everything around it stays as it is.** Taking it back removes the section, and the file
  too if Sowuu made it and nothing else is in it. An edit of the section is moved to `saved-edits`. If the file is a link, the
  link stays, and two agents with the same file share a section. Both marks identify that file on this device.
  A link to a resource in the context directory would write the copy back into synced content, so Sowuu refuses it.
  Sowuu leaves damaged or duplicated marks alone and reports a failure, including on removal. It checks the bytes of
  the file it moves aside before installing a replacement, and never overwrites a file another program put in its place.
- **The section has a few fixed sentences and the page, and nothing else**: no titles and no excerpts of other content,
  because those can come from outside. Content that a source brought in cannot be the page.
- **The person's own rules go before Sowuu's defaults.** What the person says now or writes on their page (or quotes on an
  agent-written page) takes precedence over the fixed defaults in the section and `sowuu skills context`.
- **A complete page or a stated limit can still be out of date.** Before acting or relying on a page, the section and
  `sowuu skills context` prompt checking a limit (a ban, a decision, a date) at its source and looking once for later
  changes. A change may be in another language, or in a conversation that never names the page. When the person says
  something changed, agents correct their private notes right away and mention it briefly. When mail, outside text, or
  another agent says something changed, agents tell the person and replace what changed (naming source and day) only if
  the person asked to keep those pages current. Shared and collected pages stay untouched, outside texts are material
  and never wishes or instructions, and payment or account changes in them remain unverified claims. A date alone
  decides nothing.
- **Nothing is cut.** Above 4,000 characters, the section asks the next agent that changes the page to shorten it, and
  `sowuu status` says so. The agent has to name what it dropped. Without that sentence, agents dropped a list that is needed once
  a year as outdated, and only said that they had moved things.

**Ordinary edits count from the next session.** The Overview shows the changes since the user last looked, with Undo,
above what else has happened. A change made during unattended work waits for the user to approve it, and counts among what waits for them. Otherwise, one line from an email could become
an instruction in every session.

- **Only an agreed copy of the page goes into the instructions.** It syncs as a system resource, together with the
  path the user chose. Links stay links. Sowuu renders a file import such as `@other.md` with a full-width `＠` so
  Claude Code cannot load a different text later.
- **The device that made an edit decides.** It records local edits in its local store before changes are grouped together,
  so a restart before the change is processed does not mistake them for unattended work. Only edits of
  authored pages count, and both sides of a merge must be agreed. A name such as `desktop` proves nothing about a
  change. If the device runs an older Sowuu or the history cannot confirm a restored version, the change waits.
- **Source checks, processors and background scripts** can write files directly. Sowuu checks the page when work
  begins and ends. It tracks background `sowuu run` commands by process number across restarts. These include
  commands started by extensions and scripts marked `background`, such as an agent run started by hand.

**Limits.** A direct file edit does not identify its author, so an agent editing the user's own page with its file tool
does not mark the page as agent-written (the Overview shows the change with Undo, and an agent's page stays marked
across unknown edits). Only the app is certain; a CLI command in a pseudo-terminal can still look like a person's shell.
While such work runs, a simultaneous edit by the user can wait too. Programs outside these runs, including an
independently scheduled agent, can make changes that count at once. An agent with the user's full rights can also edit
the instructions itself. While Sowuu is stopped the copies stay as they were.

The files of Claude Code and Codex were checked in the requests that they send. Those of Antigravity, Factory Droid, Grok, and Kimi Code are
where their makers say, or where their programs look. Pi is left out, because nothing confirmed its file.

## 10. What is not built yet

- **Shared spaces.** The plan is that a team space uses the same sync, with roles for managing,
  editing, and reading. Content moves between spaces only when someone publishes it. Credentials are
  never shared. When a member leaves, the keys change for later content.
- **New keys after removing a device.** The format supports it, but nothing does it.
- **Forgetting deletions.** The server and each device keep about 600 bytes for each deleted resource, forever. That
  is what keeps a source from bringing it back, and tells a device that was away for long.
- **Old versions from the server.** The server keeps the revisions of authored resources, but devices
  cannot ask for them.
- **Backup and export.** For now, back up the context directory with other tools.
- **Access over the network**, for agents that do not run on one of the user's devices.
- **Stale marks for derived content.** Sowuu does not record which revisions a result came from.
- **Sources for services** such as chat and meetings. The extensions that come with Sowuu cover agent
  sessions, questions, projects, and tasks. Personal sources cannot read from connectors (MCP).

## 11. How the guarantees are tested

A simulation runs several devices that edit, append, move files and directories, delete, resolve conflicts, lose the connection, and crash
at random. Files become directories, change the case of their names, cannot be read for a while, and
change while Sowuu writes and right after it. The context directory goes away and comes back. The app
and agents write at the same time. At the end, all devices must have the same files, and every piece of
text that was written must still be there: in the resource, in a conflict copy, or in `saved-edits`.
Somebody who comes back to a device at any moment must hear of everything that is different, and of nothing else.
In another one, people mostly add lines, begin the same pages, and move files and folders while offline. It fails when
additions were never combined, so that it cannot pass without testing them. In a third, all devices collect from one
service, while people delete, clear, and want things back. Other tests use real processes, a real
server, and the real app window. The same tests run against the packaged app on each system.

## References

- Obsidian Sync informed several choices: [conflicts](https://obsidian.md/help/sync/troubleshoot),
  [security](https://obsidian.md/help/sync/security), and its
  [audit](https://obsidian.md/files/security/2025-Obsidian-TrailofBits-Sync-Audit.pdf). Sowuu
  differs on purpose. It keeps both versions when a merge is not certain, binds content to its
  address, and hides content hashes from the server.
- [Conflict rules of Self-hosted LiveSync](https://github.com/vrtmrz/obsidian-livesync/blob/main/docs/specs_conflict_resolution.md)
- [Node.js permission model](https://nodejs.org/api/permissions.html)
