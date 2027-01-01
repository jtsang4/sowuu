---
description: Set up a device, connect devices, run without a screen, and repair
---

# Set up Sowuu and connect devices

Begin with `sowuu status`. It shows what waits for the user, what is set up, what is synced, and what does not work.

When the user wants all automatic work to stop, run `sowuu pause`. Sources and processors stop here and on
the other devices as they sync. Check `sowuu status` for devices that have yet to confirm or need an update.
Saving, history, sync and manual actions continue. Run `sowuu resume` when the user asks to start again.
To pause just one source, use `sowuu sub set <id> --pause`. It stays paused until `sowuu sub set <id> --resume`.
In receive-only or mirror mode this change stays here until sending is turned on. Other devices can still collect.

## One device

```sh
sowuu init                            # creates ~/sowuu. Use --root for a new or empty directory
sowuu sub sources                     # what can be pulled in here
sowuu sub add <source>                # one of them
```

To bring in an existing folder, put it at a free path such as `personal/note/archive` inside the context directory.
Keep its `index.md` if it has one. One at the top covers all files and subfolders. If it is missing,
`sowuu scan --create-index ~/sowuu/personal/note/archive --text "Read RULES.md first."` creates it, with the user's own
instruction or without `--text`.
On macOS or Linux, editors and scripts can keep using the old path after the move.
Create the link outside the context directory, pointing inwards, for example `ln -s ~/sowuu/personal/note/archive "$HOME/Field Books"`.

The background process starts by itself with the first command, and syncs from then on.
`sowuu service install` also starts it when the user logs in. For that, `sowuu` has to be installed, not
run through `npx` or `bunx`. In a container, let `sowuu daemon run` be the main process.

On macOS and Linux, the service and the app get programs and logins from the interactive login shell. A command in a terminal
passes what is set there, and so does `sowuu daemon restart`, so run it in a new terminal after a change of the profile. On
Windows, use the user's environment variables. Extensions get them too. If `sowuu status` says that Sowuu started without the
login shell's settings, the profile failed, took more than ten seconds, or replaced the shell, for example with tmux. It can
leave that out when `SOWUU_READING_PROFILE` is set. Keep credentials out of logs and replies.

Keys, settings, and history are in `~/.sowuu`. `SOWUU_HOME` names another place, for example for a second,
independent Sowuu on the same computer. `sowuu config --name <name>` changes the name that people see for
this device.

Subscribe only to what the user wants to have. The context directory must not be inside iCloud, Dropbox, or
another synced directory.

## More devices

Devices meet on a server that the user runs. It stores only encrypted data. `sowuu skills server` explains
how to run one for good, with HTTPS, S3, and backups. This starts one without Docker, for a trial on this
computer. It writes the token for `connect` into `<directory>/access-token`:

```sh
sowuu server --data <directory> --host 127.0.0.1 --port 7411 --no-print-token
```

```sh
sowuu connect https://sync.example.com --token <token>    # first device
sowuu invite                                              # first device. Valid for ten minutes, once
sowuu join                                                # other device. Asks for the invitation
sowuu sync                                                # waits until everything is exchanged
```

- `connect` prints a recovery code once. The user has to keep it. Without it and without a device, nobody
  can read the context again. Do not write it into a file or repeat it later.
- An invitation gives access to everything. Pass it only through the standard input:
  `printf %s "$INVITATION" | sowuu join`.
- A machine without a screen works the same. Add `sowuu service install`, and on Linux
  `loginctl enable-linger`, so that it runs without a login. It holds the keys, so use only machines that
  the user trusts.

Connect, join, remove a device, or disconnect only if the user asked for that.

## Extensions on several devices

The user installs an extension once, and it is on every device. For each source, the user chooses which devices
collect. The others need no setup: they receive the content and can use it. Data that each device has for itself,
such as sessions of agents, is collected by all of them, also by those that join later.

```sh
sowuu sub ls                              # which devices collect, and what does not work there
sowuu sub add <source> --on "Home server" # another device than this one. Repeat --on for several
sowuu sub set <id> --on laptop            # the one before goes on until this one has succeeded
sowuu sub set <id> --on here --on server  # for data of each device: only these, and those that join later
sowuu sub set <id> name=value             # other parameters. The source starts from the beginning
sowuu sub set <id> directory=/srv/logs --for "Home server" # a parameter that each device has for itself
sowuu ext set <id>                        # the settings of an extension. name=value changes them
sowuu ext process-on <id> laptop          # which device does the background work of an extension
```

A value that refers to content is its path, such as `topic=~/sowuu/personal/note/plan`.

## Delete what a source brought in

```sh
sowuu clear recipe/family-blog            # what was collected there, on all devices. It asks first
sowuu clear recipe/family-blog/laptop     # only that of one device, where the path names it
sowuu sub rm <id> --clear                 # the subscription and all that it brought in
sowuu ls --deleted                        # single items that were deleted, and stay away
sowuu undelete <path>                     # brings back one of them, or all below a directory
sowuu ls --deleted recipe --limit 5000 | sowuu undelete -   # everything on that list
sowuu storage                             # how much space is used, here and on the server
```

`clear` does not touch the originals, or anything that people and agents wrote. A source that is collected again
brings back what it still has. So pause or remove the subscription first, or everything returns at once. What a
service or an agent has deleted since then is lost, so ask the user before you run `clear`. Without a terminal it
needs `--yes`. The space on the server is free after a day.

An item that was deleted by itself, with `sowuu rm` or in the app, does not return, whatever its source says.

## Settings and credentials

Settings sync, except those marked `only on this device`. Credentials do not sync. Store them on the device that collects, with `sowuu ext secret` there.
Let the user decide which device collects, because another one can be logged in with another account.

## Repair

| What you see                                | What to do                                                                                    |
| ------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `Update Sowuu on this device`               | `sowuu update`, or update the app. A refused change is tried again automatically              |
| `Update the Sowuu server`                   | Update the server. The devices resume syncing by themselves                                   |
| `Updated. Apply it with …`                  | `sowuu daemon restart`                                                                        |
| `DELETIONS PAUSED: … is not available`      | The directory or its disk is missing. Bring it back. Do not run `init` again                  |
| `DELETIONS PAUSED: … resources disappeared` | Ask the user. `sowuu undelete` brings them back, `sowuu scan --confirm-deletions` confirms it |
| `Waiting: … (two versions)`                 | `sowuu read <path>` shows both versions and says how to merge them                            |
| A source shows an error                     | `sowuu sub ls` has the message. `sowuu sub run <id>` tries again                              |
| `Failed once`                               | Sowuu tries again unless paused. Until it succeeds, content of this source may be old         |
| `Last seen by the sync server`              | That device has been away. The time is its last contact, not a successful check               |
| `Waiting: … on …`                           | Something of an extension needs the user. The line says on which device, and what to do       |
| An extension failed                         | `sowuu ext ls` has the message                                                                |
| Something else                              | `sowuu daemon logs` prints where the log is                                                   |

Files stay on the disk through all of this. Never delete `~/.sowuu`, because it holds the keys and the
history. If `SOWUU_HOME` is set, they are there.
