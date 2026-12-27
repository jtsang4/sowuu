---
description: Set up a device, connect devices through a server, run Sowuu on a machine without a screen, and repair it
---

# Set up Sowuu and connect devices

Begin with `sowuu status`. It shows what is set up, what is synced, and what needs attention.

## One device

```sh
sowuu init                            # creates ~/sowuu. Another place: --root <directory>
sowuu sub sources                     # what can be pulled in, such as sessions of Claude Code
sowuu sub add agent-sessions/claude-code
```

The background process starts by itself with the first command, and syncs from then on.
`sowuu service install` also starts it when the user logs in. For that, `sowuu` has to be installed, not
run through `npx` or `bunx`. In a container, let `sowuu daemon run` be the main process.

Keys, settings, and history are in `~/.sowuu`. `SOWUU_HOME` names another place, for example for a second,
independent Sowuu on the same computer.

Subscribe only to what the user wants to have. The context directory must not be inside iCloud, Dropbox, or
another synced directory.

## More devices

Devices meet on a server that the user runs. It stores only encrypted data. `sowuu skill server` explains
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

Ask the user before you connect, join, remove a device, or disconnect.

## Extensions on several devices

Extensions from npm or Git and all subscriptions apply to every device. Credentials do not, so give them to each device
that needs them, with `sowuu ext secret`. For most sources one device pulls and the others receive the content.

```sh
sowuu sub ls                            # which device pulls, and what does not work there
sowuu sub set <id> --here               # pull here instead. Changes nothing if this device cannot
sowuu sub add <source> --also           # pull here too, for example with another account
sowuu sub set <id> --pause-here         # data of each device: leave this one out
sowuu ext disable <id> --here           # do not run an extension on this device
sowuu ext process-here <id>             # do the background work of an extension here
sowuu config --ask-extensions yes       # ask before running what another device installed
sowuu ext approve <id>                  # the user's answer. Do not give it for them
```

## Repair

| What you see                      | What to do                                                                                    |
| --------------------------------- | --------------------------------------------------------------------------------------------- |
| `Updated. Apply it with …`        | `sowuu daemon restart`                                                                        |
| `PAUSED: … is not available`      | The directory or its disk is missing. Bring it back. Do not run `init` again                  |
| `PAUSED: … resources disappeared` | Ask the user. `sowuu undelete` brings them back, `sowuu scan --confirm-deletions` confirms it |
| `Conflict: …`                     | See `sowuu skill context`                                                                     |
| A source shows an error           | `sowuu sub ls` has the message. `sowuu sub run <id>` tries again                              |
| `Attention: …`                    | Something of an extension needs the user. The line says on which device, and what to do       |
| An extension failed               | `sowuu ext ls` has the message                                                                |
| Something else                    | `sowuu daemon logs` prints where the log is                                                   |

Files stay on the disk through all of this. Never delete `~/.sowuu`, because it holds the keys and the
history. If `SOWUU_HOME` is set, they are there.
