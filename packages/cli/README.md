# Sowuu

Personal context for any AI agent: plain files on your disk, with history, synced between your
devices.

This package is the command line program. It needs Node.js 24.15 or newer.

```sh
npm install -g sowuu    # or: pnpm add -g sowuu, bun add -g sowuu
sowuu init              # creates ~/sowuu
sowuu --help
```

To try it without installing, use `bunx sowuu`, `npx sowuu` or `pnpm dlx sowuu`. `bunx --bun sowuu` runs
in Bun and needs no Node.js.

The desktop app contains the same program, so you need only one of the two on a device.
