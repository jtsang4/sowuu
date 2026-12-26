# Working on Sowuu

- `docs/design.md` explains what the system must guarantee and why. Update it in the same change when
  behaviour diverges from it.
- `packages/core/src/store.ts` owns files, history and conflicts. `packages/core/src/sync` owns
  encryption and the exchange with a server. `packages/server` only sees sealed data.
- `packages/sdk` is the public contract for extensions. Official extensions in `extensions/` must not
  use anything else.

```sh
pnpm install
pnpm check    # format, lint, types
pnpm test     # includes a simulation of several devices that edit, crash and go offline at random
SIMULATION_SEED=189 SIMULATION_RUNS=1 SIMULATION_TRACE=1 pnpm test simulation   # replay one run
```

Changes to `store.ts` or `sync/` need a longer simulation: `SIMULATION_RUNS=400 pnpm test simulation`.
Do not commit host names, credentials or paths from a developer's machine.
