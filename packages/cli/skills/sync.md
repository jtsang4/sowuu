---
description: Set up a device, connect devices, run without a screen, and repair
---

# Set up Sowuu and connect devices

Begin with `sowuu status` for setup, sync, known problems and what waits for the user.

When the user wants all automatic work to stop, run `sowuu auto pause`. Sources and processors stop here and on
the other devices as they sync. Check `sowuu status` for devices that have yet to confirm or need an update.
Saving, history, sync and manual actions continue. Run `sowuu auto resume` when the user asks to start again.
To pause one subscription on request, use `sowuu auto pause <id>`. Resume it with `sowuu auto resume <id>`.
In receive-only or mirror mode this change stays here until sending is turned on. Other devices can still collect.

## One device

Keep the context outside other synced directories such as iCloud or Dropbox. Before subscribing, check that
the user wants that source and scope. `sowuu auto sources` identifies sources that start on every device.

```sh
sowuu init                            # defaults to ~/sowuu. Use --root for a new or empty directory
sowuu auto sources                    # what can be pulled in here
sowuu auto add <source>               # add name=value for each parameter marked *
```

### What this person's agents can reach here

Only when the user asks agents to carry their affairs on (not a plain "set up Sowuu" or library only): run
`sowuu agents tools` first, before searching directories or reading config files (never read keys, tokens or agent
config files directly). Inspect `--help` of relevant installed programs and `SKILL.md` of relevant skills.

Reading with programs, skills and connectors already on this device is covered when the request covers carrying their
affairs on or names the service; sending, spending, changing or deleting always waits for explicit consent.

Note in a few lines on the user's agent page (`sowuu agents add`) what this device's agents can reach, how to read and
act with each, and what needs a yes, and show those lines to the user, so interactive and limited background runs both
know it. Bring read-only content into Sowuu (`sowuu skills`) so background runs see new items as changes; prefer one
source per program when it has several lists. Tell the user in one or two sentences what was connected, where the
content now is, who can read it, and how to stop it. Connectors (MCP) work in interactive sessions and via device
allowlists in limited runs, not background polling yet.

To bring in an existing folder, put it at a free path such as `personal/note/archive` inside the context directory.
Keep its `index.md` if it has one. One at the top covers all files and subfolders. If it is missing,
`sowuu scan --create-index ~/sowuu/personal/note/archive --text "Read RULES.md first."` creates it, with the user's own
instruction or without `--text`.
On macOS or Linux, editors and scripts can keep using the old path after the move.
Create the link outside the context directory, pointing inwards, for example `ln -s ~/sowuu/personal/note/archive "$HOME/Field Books"`.

Commands that need the background process start it automatically. Sync starts once connected.
`sowuu service install` also starts it when the user logs in. For that, `sowuu` has to be installed, not
run through `npx` or `bunx`. In a container, let `sowuu daemon run` be the main process.

On macOS and Linux, the service and the app get programs and logins from the interactive login shell. A process started
from a terminal inherits its settings. After a profile change, run `sowuu daemon restart` in a new terminal. On
Windows, use the user's environment variables. Extensions get them too. If `sowuu status` says that Sowuu started without the
login shell's settings, the profile failed, took more than ten seconds, or replaced the shell, for example with tmux. It can
leave that out when `SOWUU_READING_PROFILE` is set. Keep credentials out of logs and replies.

Keys, settings, and history are in `~/.sowuu`. `SOWUU_HOME` names another place, for example for a second,
independent Sowuu on the same computer. `sowuu config --name <name>` changes the name that people see for
this device.

## More devices

Devices meet on a server that the user runs. It receives the contents of files encrypted. `sowuu skills server` explains
how to run one for good, with HTTPS, S3, and backups. This starts one without Docker, for a trial on this
computer. It writes the token for `connect` into `<directory>/access-token`:

```sh
sowuu server --data <directory> --host 127.0.0.1 --port 7411 --no-print-token
```

```sh
sowuu connect http://127.0.0.1:7411 --token <token>       # first device in this trial
sowuu invite                                              # first device. Valid for ten minutes, once
sowuu join                                                # other device. Asks for the invitation
sowuu sync                                                # wait for a sync on this device
```

- Use the server's HTTPS address instead for other computers.
- `connect` prints a recovery code once. The user has to keep it. Without it and without a device, nobody
  can read the context again. Do not write it into a file or repeat it later.
- An invitation gives access to everything. Pass it only through the standard input:
  `printf %s "$INVITATION" | sowuu join`.
- A machine without a screen works the same. Add `sowuu service install`, and on Linux
  `loginctl enable-linger`, so that it runs without a login. It holds the keys, so use only machines that
  the user trusts.

Connect, join, remove a device, or disconnect only if the user asked for that.

## Extensions on several devices

Extensions installed from npm or Git sync. An extension from a local directory runs only on this device.
Other devices can receive its content.

A new subscription normally collects here. Sources with data from each device start on all devices, even with `--on`.
Check `sowuu auto sources` first and get consent for that scope. Devices that join later also collect these sources.

```sh
sowuu auto ls                              # which devices collect, and what does not work there
sowuu auto add <source> --on "Home server" # for a shared source, choose the collector
sowuu auto set <id> --on laptop            # the previous collector continues until this one succeeds
sowuu auto set <id> --on here --on server  # for data of each device: only these, and those that join later
sowuu auto set <id> name=value             # other parameters. The source starts from the beginning
sowuu auto set <id> directory=/srv/logs --for "Home server" # a parameter that each device has for itself
sowuu ext set <id>                         # the settings of an extension. name=value changes them
sowuu ext process-on <id> laptop           # choose a processor device for a synced extension
```

A value that refers to content is its path, such as `topic=~/sowuu/personal/note/plan`.

## Delete what a source brought in

```sh
sowuu clear recipe/family-blog            # clear collected items known here
sowuu clear recipe/family-blog/laptop     # only that of one device, where the path names it
sowuu auto rm <id> --clear                 # remove it and clear its items if distinguishable
sowuu ls --deleted                        # single items that were deleted, and stay away
sowuu undelete <path>                     # brings back one of them, or all below a directory
sowuu ls --deleted recipe --limit 5000 | sowuu undelete -   # everything on that list
sowuu storage                             # how much space is used, here and on the server
```

Clearing leaves originals and authored pages alone. It syncs when sending is enabled. Pause or remove the
subscription first to keep the source from bringing items back. What is gone at the source can be lost.
Get the user's consent before clearing, including with `auto rm --clear`. Both commands need `--yes` without
a terminal. Freeing space on the server can take a day.

A source cannot bring back an item deleted with `sowuu rm` or in the app unless the user asks to restore it.

## Settings and credentials

Settings sync, except those marked `only on this device`. Credentials do not sync. Have the user run
`sowuu ext secret <id> <name>` on the collecting device.
Let the user decide which device collects, because another one can be logged in with another account.

## Repair

| What you see                                | What to do                                                                                    |
| ------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `Update Sowuu on this device`               | `sowuu update`, or update the app. A refused change is tried again automatically              |
| `Update the Sowuu server`                   | Update the server. The devices resume syncing by themselves                                   |
| `Updated. Apply it with …`                  | `sowuu daemon restart`                                                                        |
| `DELETIONS PAUSED: … is not available`      | The directory or its disk is missing. Bring it back. Do not run `init` again                  |
| `DELETIONS PAUSED: … resources disappeared` | Ask the user. `sowuu undelete` brings them back, `sowuu scan --confirm-deletions` confirms it |
| `Waiting: … (two versions)`                 | `sowuu read <path>` names the other copy in `conflicts/`. Open it before merging              |
| A source shows an error                     | `sowuu auto ls` has the message. `sowuu auto run <id>` tries again                            |
| `Failed once`                               | Sowuu tries again unless paused. Until it succeeds, content of this source may be old         |
| `Last seen by the sync server`              | That device has been away. The time is its last contact, not a successful check               |
| `Waiting: … on …`                           | Something of an extension needs the user. The line says on which device, and what to do       |
| An extension failed                         | `sowuu ext ls` has the message                                                                |
| Something else                              | `sowuu daemon logs` prints where the log is                                                   |

Keep the keys and history in `~/.sowuu` safe, or in `SOWUU_HOME` if set. Never delete that directory.
