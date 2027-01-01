# Working on Sowuu

- `docs/design.md` begins with what Sowuu is for and that it prescribes no structure. Judge every change by that. Then it
  explains what the system must guarantee and why. Update it in the same change when behaviour diverges from it.
- `packages/core/src/store.ts` owns files, history and conflicts. `packages/core/src/sync` owns
  encryption and the exchange with a server. `packages/server` only sees sealed data.
- `packages/sdk` is the public contract for extensions, and `packages/ui` the design system that the
  desktop app and extension pages share. Official extensions in `extensions/` must not use anything
  else.

- `packages/cli/skills` has the instructions that `sowuu skills` prints, and `packages/cli/author` the
  template of `sowuu ext new`. Change them together with the commands they mention. `skills/sowuu` is
  installed on other people's computers and does not update there, so keep it free of details.
- `scenarios` lets real agents carry the affairs of invented people on with a version of Sowuu, and judges the result.
  `scenarios/README.md` says how to run it. It uses models, so CI never does.
- How to work with the content of one extension belongs to the `skill` of that extension, not to `packages/cli/skills`.

```sh
pnpm install
pnpm check    # format, lint, types
pnpm build    # the command line program, then the desktop app; tests of the app need it
pnpm test     # includes a simulation of several devices that edit, crash and go offline at random
SIMULATION_SEED=189 SIMULATION_RUNS=1 SIMULATION_TRACE=1 pnpm test simulation   # replay one run
```

On a Mac, tests of the app and `shots.ts` show no window and leave the clipboard alone, because somebody may be working
there. `SHOW_WINDOWS=1` shows the windows. Start the app in tests only through `apps/desktop/test/demo.ts`.

Changes to `store.ts` or `sync/` need a longer simulation: `SIMULATION_RUNS=400 pnpm test simulation`.

## User interface

The app is written in Svelte 5 with runes. Models know older Svelte better, so rely on the official
tools instead of memory:

- Load the skills `svelte-code-writer` and `svelte-core-bestpractices` in `.agents/skills` first.
- Look things up with the MCP server `svelte` in `.mcp.json`, or on the command line:
  `pnpm exec svelte-mcp get-documentation '$derived,snippet'`.
- `pnpm check:svelte [files]` runs the official autofixer over all components. Issues fail the check,
  suggestions are for you to judge.

Read `docs/design-system.md` before changing how something looks. Use its tokens and the components
of `@sowuu/ui`, and look at the result:

```sh
node apps/desktop/test/shots.ts <directory> [en|zh-CN] [dark]   # pictures of every screen
```

Every text goes through `t()` and has a Chinese translation in `zh.ts`; a test checks that.

Do not commit host names, credentials or paths from a developer's machine.

## Rules from earlier work

`.agents/rules` holds what we learned from working together, one file for each topic. Read what fits before you begin:

- `.agents/rules/designing.md`: before you propose or change a command, an interface, a concept, or the structure of
  the system, and again when the user objects to a proposal.
- `.agents/rules/scope.md`: before you start a change, before you set something differently from its default,
  and before you send an answer that leaves the user steps to do by hand or limits to remember.

When looking back brings a new lesson, improve the file it belongs to. Add a file only for a new topic, and list it
here with when to read it. Write lessons so that they help with other problems too, and delete what no longer does.

## Notes about one computer

`AGENTS.local.md` at the root, to which `CLAUDE.local.md` links, holds what is true only for one
computer, such as how to sign there. Git ignores both. Read it when it exists, and write such facts
there, never in tracked files.
