<p align="center">
  <img src="docs/images/icon.svg" width="112" alt="" />
</p>
<h1 align="center">Sowuu</h1>
<p align="center">
  Personal context for any AI agent: plain files on your disk, with history, synced between your
  devices.
</p>

- Every resource is a directory with an `index.md`. Any agent can read, search and edit it.
- Every change is kept. When two devices disagree, both versions stay until someone merges them.
- Sync is optional, runs through your own server, and is end-to-end encrypted.
- Machines without a screen take part like any other device.

Early development. [docs/design.md](docs/design.md) describes the design and current state.

## See what it could do for you

Before you install anything, give this to Claude Code, Codex, or another agent on your computer:

```text
Read docs/discover.md in https://github.com/jtsang4/sowuu. Then look through the past agent sessions on this computer that I took part in, both for what is worth keeping in them and as clues to where else my information is scattered. Show me what lasting context I could build with Sowuu, and with which extensions. Only read, install nothing.
```

You get a short report: what you could build up from your sessions and from the tools and services that you use, where each part comes from, and which
source to connect first. The agent reads the sessions of your other agents too, so parts of them go to the provider of its model.

## Install

**The app** for macOS, Windows and Linux is on the
[releases page](https://github.com/jtsang4/sowuu/releases/latest), for Intel/AMD (`x64`, `amd64`,
`x86_64`) and ARM (`arm64`). Windows shows a warning, because the installer is not signed.

**Only the command line program**, for example on a server, needs Node.js 24.15 or newer. Use the
package manager you like:

```sh
npm install -g sowuu
pnpm add -g sowuu
bun add -g sowuu
```

To try it without installing, put `bunx`, `npx` or `pnpm dlx` in front of each command, as in
`bunx sowuu init`. `bunx --bun sowuu` needs no Node.js. Install it before you use
`sowuu service install`, because these caches are emptied later.

`sowuu update` updates Sowuu with the package manager that installed it, and restarts the background
process.

Before updating from 0.9.1 or older, stop Sowuu and copy both `~/.sowuu` (or `$SOWUU_HOME`) and your
context directory (`~/sowuu`):

```sh
sowuu daemon stop
cp -a ~/.sowuu ~/.sowuu.bak
cp -a ~/sowuu ~/sowuu.bak
```

Once a page has a folder name outside lowercase ASCII (such as capitals, spaces, or Chinese), Sowuu
0.9.1 cannot open that local database and other devices still on 0.9.1 refuse that page until
updated. To go back to 0.9.1:

```sh
sowuu agents rm                             # 0.9.1 does not know this text in your agents' instructions
sowuu daemon stop
sowuu update 0.9.1                          # or reinstall the 0.9.1 app
mv ~/.sowuu ~/.sowuu.new && mv ~/sowuu ~/sowuu.new
cp -a ~/.sowuu.bak ~/.sowuu && cp -a ~/sowuu.bak ~/sowuu
sowuu status
```

Pages written while on the newer version stay in `~/sowuu.new` if you want to copy them back under
lowercase ASCII folder names. If a sync server already received such a page, 0.9.1 keeps syncing
other pages and refuses only that one until you also restore the server backup (see
[docs/server.md](docs/server.md#back-up-restore-and-update)) or update every device.

The app contains the `sowuu` command and needs no Node.js. Every terminal that you open afterwards has it:

| System                 | When                                                       |
| ---------------------- | ---------------------------------------------------------- |
| macOS                  | You opened the app once, from the **Applications** folder  |
| Windows                | The app is installed. The installer adds it to your `PATH` |
| Debian, Ubuntu (`deb`) | The app is installed                                       |
| Linux (`AppImage`)     | You opened the app once                                    |

On macOS and with the `AppImage`, the app links `sowuu` into the first of `~/.local/bin`, `~/bin`, and
`/usr/local/bin` that is in your `PATH`, that you can write to, and that Homebrew does not use. If there is
none, it adds `~/.sowuu/bin` to the profile of your shell, such as `~/.zshrc`. It leaves a `sowuu` that you
have already, such as the one from npm. With `SOWUU_NO_MODIFY_PATH=1` in your environment, nothing is
changed, and **Settings → General** shows the directory to add yourself.

Set up a device in the app, or with `sowuu init`, which creates `~/sowuu`. For another new or empty directory use `--root`.
To bring an existing folder into Sowuu without breaking its old path, move it only if links work in its parent
directory, it is on the same disk as `~/sowuu`, no program has it open, nothing else syncs it (iCloud, Dropbox, Git),
and it is not a link and has none. Then move it to a free path such as `~/sowuu/personal/note/archive` (`test ! -e`),
keep your `index.md` or add one with `sowuu scan --create-index ~/sowuu/personal/note/archive` (pass
`--text "Read RULES.md first."` for a short first page), and link the old path inwards with
`ln -s ~/sowuu/personal/note/archive "$HOME/Field Books"`. Otherwise leave the folder where it is.

Sync between devices:

```sh
sowuu server --host 0.0.0.0                 # on a machine the others can reach; put HTTPS in front
sowuu connect https://sync.example.com --token <access token>   # first device
sowuu invite                                # first device: prints an invitation
sowuu join                                  # each further device: asks for the invitation
sowuu service install                       # keep it running after a restart
```

## What it is

Sowuu holds your personal context, mainly for your agents. The aim is that they know you well enough to move
your affairs forward on their own, in several projects and outside of them, and need your attention only for
what really takes you.

It is Markdown with attachments in one directory, `~/sowuu`, so you can read it without Sowuu: agent sessions,
notes, tasks, and anything that an extension brings in, or that you write there yourself.

Sowuu does not prescribe how you organize any of this. The tasks and projects that come with it are one option. Leave
them out, replace them, or let your agent make something that follows your own habits.

## How it works

- Each piece of content is a directory with an `index.md`, such as `~/sowuu/personal/todo/k3f9x2`.
- A background process saves every change as a version that you can restore.
- If you connect a server, the process encrypts each change and sends it to your other devices. The
  server cannot read the content or its names.
- When two devices change the same lines, both versions stay until you or an agent merges them.
- Extensions pull content from other places and add types, actions, pages, and skills for agents. Sessions of Claude Code,
  Codex, Antigravity, Factory Droid, Grok, Kimi Code and Pi, personal sources, saved copies of pages, routines, questions
  that agents have for you, phone reminders, projects, and tasks come with Sowuu.

[docs/design.md](docs/design.md) has the guarantees, the reasons, and the limits.

## Use from agents

### Choose a page for your agents

Choose one page you wrote about yourself. Your agents read it at the start of every session.

```sh
sowuu agents add                            # Sowuu instructions only, or re-enable your page
sowuu agents add --no-page                  # Sowuu instructions only, dropping a previously chosen page
sowuu agents add ~/sowuu/personal/note/me   # or any page you wrote, with any headings
sowuu agents                                # show the page and files on each device
sowuu agents rm                             # takes it back
```

Sowuu puts the page into the file that the agent reads at the start of each session, such as `~/.claude/CLAUDE.md` or `~/.codex/AGENTS.md`, as a
marked part. The rest of the file stays as it is. It works for Claude Code, Codex, Antigravity, Factory Droid, Grok, and
Kimi Code, including those you install later. With `--all`, it is for all your devices. If you keep these files in Git,
the page can go into a commit. Before uninstalling Sowuu, run `sowuu agents rm` (or `sowuu agents rm --all` for all
devices). Removing the program alone leaves the last copy in each file.

Ordinary edits apply from the next session. The Overview shows what changed and offers Undo. Edits from background work
wait for you to approve or undo them in Overview, or with `sowuu agents approve` and `sowuu agents undo`.

### Skill for agents

A [skill](skills/sowuu/SKILL.md) tells agents how to use Sowuu. Install it for Claude Code, Codex, and
others with one of these:

```sh
npx skills add jtsang4/sowuu
bunx skills add jtsang4/sowuu
```

Claude Code also learns from it _when_ to use Sowuu. Codex sees only the names of skills, unless you change that in its
settings. So there, name Sowuu in your question, or choose a page as above.

The skill is short and hardly ever changes. The instructions themselves come from `sowuu skills`, so they always
fit the installed version, and the agent reads only what it needs at the moment.

### What agents work with

**Files.** Without the skill, tell the agent about `~/sowuu`. Its `README.md` explains the layout. Each type has
a `LIST.md`, and a text search finds the rest. An agent can edit and create files directly.

**Commands.** They find and show any content, and name it by its directory. With `--json`, they print JSON.

```sh
sowuu search login timeout
sowuu search https://example.com/spec   # all about a link, and first of all what you wrote about it
sowuu search . export                   # the same for a folder, here with a word
sowuu changes                        # what is different since yesterday, or since you last asked
sowuu ls todo --where status=open
sowuu ls --deleted                   # deleted resources, which `sowuu undelete` brings back
sowuu read ~/sowuu/personal/todo/k3f9x2
```

**Skills of extensions.** Each extension says how to work with its content and brings scripts for it. They are in
`~/sowuu/skills`, for you as well as for agents:

```sh
sowuu skills todo                                                    # how to work on tasks
sowuu run ~/sowuu/skills/todo/scripts/add.ts --title "Fix the login"
sowuu run ~/sowuu/skills/todo/scripts/claim.ts --task ~/sowuu/personal/todo/k3f9x2
```

When devices are connected, only one agent can claim a task.

**Questions for you.** An agent that works without you asks what only you can decide. You answer on any device, with one click
or one sentence, and agree there to what may be sent, paid, or deleted. Work that remains stays on the Overview.
To continue automatically after answers, tell your agent directly, “When I’ve answered, go on by yourself.”
This applies to questions asked on that computer. You can also turn it on there from the card or with:

```sh
sowuu auto add questions/go-on
```

## Extensions

With `sowuu skills personal-sources` your agent connects a web address, file or program, checks it hourly and
tells you what came in. The conversion sees only the input. Repair samples stay on the collecting device.
Programs run with your rights. Sowuu asks the agent to confirm your consent even for a preview.
It cannot stop an agent from running a program directly.

```sh
sowuu auto add agent-sessions/codex         # keep your Codex sessions, on each of your devices
sowuu ext add @me/sowuu-crm                 # npm, with the registries in your .npmrc
sowuu ext add "git:git@github.com:me/extensions.git:packages/telegram#v0.3.0"
sowuu ext add ./my-extension                # a directory, on this device only
```

You install an extension once, and it is on all your devices. For each source you choose which device collects it,
for example the one that is logged in. The others need no setup and can read and work on everything:

```sh
sowuu auto set <id> --on "Home server"      # takes over once it has succeeded there
```

What an extension lets you set is under **Settings** in its row, or in `sowuu ext set <id>`.

For your own kind of page to show upcoming and overdue dates on the Overview and in reminders, ask your agent to add a
small types-only extension for it.

While you use a computer with Sowuu running, you usually get a reminder four hours before an open deadline,
unless you’ve seen it in time on any device. **Mute** on a reminded card or `sowuu auto mute repair` turns off reminders
for a type. Use `sowuu auto unmute repair` to turn them back on.

If you still haven’t seen the item, Sowuu can remind you on your phone about ten minutes later. In
[ntfy](https://ntfy.sh), subscribe with a long, random name. Use the same name after `topic=` below,
or add it under **Settings → Automatic → Messages to you**.
**The server and anyone who knows the name can read your reminders.** To use your own server, add `server=https://…`.

```sh
sowuu auto add ntfy/phone topic=<subscription-name> --on "Home server"
sowuu auto confirm <code>
```

Check the test message before entering its code. By default each reminder includes the title and deadline.
`shows=all` adds the text. `shows=nothing` leaves out the title. Choose a device that stays awake.

Reminders due between 22:00 and 08:00 move to 20:00 the evening before. If something new comes up overnight
and ends before 10:00, a computer you’re using can tell you right away. Your phone waits until 07:00 and
skips anything that has already ended.

**Automatic** in the settings and `sowuu auto` show everything that runs by itself. **Pause automatic runs** there or `sowuu auto pause` stops
all of it, also the notifications. Saving and sync continue.
`sowuu status` shows which devices have yet to confirm. Use `sowuu auto resume` to start again.

An extension runs with all rights of your user. Install only what you trust.

To write one, ask your agent, for example: "Write a Sowuu extension that keeps my starred GitHub
repositories." With the skill above, it knows how to. Or begin yourself:

```sh
sowuu ext new my-extension                  # with a guide, types, and a working source
cd my-extension
sowuu dev check                             # checks it in a trial space; runs sources and processors for real
```

[docs/extensions.md](docs/extensions.md) shows how to write, try, and publish one.

## What is not finished

Sowuu is in early development. Formats and commands can still change, so keep a backup.

- There are no spaces for teams. One person and their devices share one space.
- Removing a device stops its access but does not change the encryption keys.
- Old versions do not sync. A new device receives only the present version of each resource.
- There is no built-in backup or export. Back up the context directory with other tools.
- Agents need a shell or files on a device that runs Sowuu. A chat in a browser cannot use it.

## Develop

Needs Node.js 24.15 or newer and pnpm 10 or newer.

```sh
pnpm install
pnpm check    # format, lint, types
pnpm build    # the command line program, then the desktop app
pnpm test     # builds first, and includes a simulation of several devices
```

| Directory         | Content                                                               |
| ----------------- | --------------------------------------------------------------------- |
| `packages/core`   | Files, history, conflicts, encryption, sync, and running extensions   |
| `packages/server` | The sync server                                                       |
| `packages/cli`    | The `sowuu` command, with the background process                      |
| `packages/sdk`    | The contract for extensions                                           |
| `packages/ui`     | Design system and components, [explained here](docs/design-system.md) |
| `apps/desktop`    | The desktop app                                                       |
| `extensions`      | Extensions that come with Sowuu                                       |
| `examples`        | Examples from the extension guide                                     |
| `skills`          | The skill that people install for their agents                        |
| `scenarios`       | Multi-day trials that run real agents on Sowuu and judge the result   |

Tests use temporary directories. To try a build without touching your own context, set `SOWUU_HOME`
to a new directory and run `sowuu init --root <another new directory>`.

## License

[MIT](LICENSE)
