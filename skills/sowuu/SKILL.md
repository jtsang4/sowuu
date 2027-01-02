---
name: sowuu
description: Sowuu keeps the user's context as local files in their own order. It can sync devices and collect past agent sessions. Use when the user mentions Sowuu, ~/sowuu or sowuu://, asks to remember or correct something, look up past work or decisions, hand work over, tell all agents something, keep a page, feed or file up to date, or set up, sync or extend Sowuu. Ask before running unknown programs, using keys, spending or acting outward; never read config files for secrets. After an update or conversation compaction, run `sowuu skills <topic>` again.
---

# Sowuu

Before acting, run `sowuu skills <topic>` in a separate call and follow the instructions.

```sh
sowuu skills context       # find, save, change or hand over work
sowuu skills sync          # set up, connect devices, run a server, repair
sowuu skills extensions    # write an extension
sowuu skills               # list available topics, e.g. to find one for a source
```

A topic ends with `[sowuu:skills] end of <topic>`. If cut short, read the file named on its first line.

If the command is missing, try the desktop app's copy on macOS at `/Applications/Sowuu.app/Contents/Resources/bin/sowuu`
or on Windows at `%LOCALAPPDATA%\Programs\@sowuudesktop\resources\bin\sowuu.cmd`.
Without the app, use `npx -y sowuu` or `bunx sowuu` with Node.js 24.15 or newer. Install only on request.
If `skills` is unknown, ask the user to update Sowuu.
