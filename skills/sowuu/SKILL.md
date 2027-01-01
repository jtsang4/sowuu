---
name: sowuu
description: Sowuu keeps the user's personal context, in whatever order they like, and their past agent sessions, as Markdown files that sync between their devices. Read the topic separately before trying a source. Ask before running a source program, even for `--help`. Use when the user mentions Sowuu, ~/sowuu, or a sowuu:// address, asks to remember something, to look up what was done or decided before, or to leave unfinished work for another agent, wants a task recorded or claimed there, wants all agents to know something about them, wants to set up sync or a server for Sowuu, or wants to write, test, or publish a Sowuu extension. After the conversation is summarized or compacted, run `sowuu skills <topic>` again.
---

# Sowuu

The instructions are part of the `sowuu` command, so they always fit the installed version. This file
only says how to get them.

```sh
sowuu skills            # lists the topics
sowuu skills <topic>    # prints one
```

| The user wants to                                                                | Topic        |
| -------------------------------------------------------------------------------- | ------------ |
| find or save context, choose a page for agents, hand over work or work on a task | `context`    |
| bring in content from a service, or add a type, an action, or a page             | `extensions` |
| set up a device, connect devices, run a server, or repair any of these           | `sync`       |

`sowuu skills` lists more topics: details that these three refer to, and one for each installed extension that says how
to work with its content.

Print the topic before you do anything else, and follow it. Print it again after an update of Sowuu, and
after the conversation was summarized or compacted.

The output ends with `[sowuu:skills] end of <topic>`. If that line is missing, the output was cut off. Then
read the file that its first line names.

## If the command is missing

1. The desktop app contains it. A terminal that was open before the app was installed does not find it yet:
   - macOS: `/Applications/Sowuu.app/Contents/Resources/bin/sowuu`
   - Windows: `%LOCALAPPDATA%\Programs\@sowuudesktop\resources\bin\sowuu.cmd`
2. Without the app, it runs from npm with Node.js 24.15 or newer: `npx -y sowuu skills`, or
   `bunx sowuu skills`. Unless they asked you to install Sowuu, ask the user before you install it
   permanently with `npm install -g sowuu`, `pnpm add -g sowuu`, or `bun add -g sowuu`.
3. If it answers `unknown command 'skills'`, it is older than these instructions. Ask the user to update
   the app or the package.
