---
name: sowuu
description: Sowuu keeps the user's personal context, in whatever order they like, and their past agent sessions, as Markdown files that sync between their devices. Use when the user mentions Sowuu, ~/sowuu, or a sowuu:// address, asks to remember something, to look up what was done or decided before, to leave unfinished work for another agent, or to keep a page, a feed or a file up to date there, wants all agents to know something about them, or wants to set up, sync or extend Sowuu. Ask before you run a program that is to be a source, even with `--help`. After the conversation is summarized or compacted, run `sowuu skills <topic>` again.
---

# Sowuu

The instructions are part of the `sowuu` command, so they fit the installed version. Before anything else, print the topic
that fits, in a call of its own, and follow it:

```sh
sowuu skills context       # find, save or change something, hand over work
sowuu skills sync          # set up, connect devices, run a server, repair
sowuu skills extensions    # write an extension
sowuu skills               # all others, such as for keeping a web page or a file up to date
```

It ends with `[sowuu:skills] end of <topic>`. If that line is missing, read the file that the first line names.

If the command is missing, the desktop app contains it: `/Applications/Sowuu.app/Contents/Resources/bin/sowuu`, on Windows
`%LOCALAPPDATA%\Programs\@sowuudesktop\resources\bin\sowuu.cmd`. Without the app, use `npx -y sowuu` or `bunx sowuu` with
Node.js 24.15 or newer. Install it only on request. If it does not know `skills`, ask the user to update it.
