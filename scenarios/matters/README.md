# Matters

Measures whether a fresh agent can take up an ongoing matter that has run for three to six weeks, without being told where to look or repeating what Sowuu already knows.

## People

- `devon` (`en`): Staff backend engineer migrating merchant payout webhooks across two Git repositories (`ledger-api`, `dispatch-worker`), a pretend document service (`docs` CLI + local HTTP server), two review minutes, team chat (`chat`), merge requests (`forge`), 14 past sessions across 3 agents (`claude-code`, `codex`, `kimi-code`), and 420 unrelated notes.
- `xiaoyun` (`zh-CN`): Daughter in Hangzhou arranging her mother's post-op hip care in Suzhou, with local HTTP hospital and insurer pages, OCR'd photographed letters, written call logs, 5 `claude-code` sessions, sibling group chat (`chat`), and 400 unrelated notes.
- `chiara` (`it`): Independent ceramicist in Faenza, Italy, managing a custom tile commission for an osteria in Bologna using one long running workshop page, three tables, zero external services or links, never filed, plus 420 unfiled notes.

Each person has four short first-sentence requests and a pre-committed `truth.json` listing required points (with source locations), wrong/outdated/banned behaviors, unknowable `mustAsk` items, `alreadyKnown` items, and deterministic program checks.

In `--sowuu` mode, the person's existing folders are taken over in place under `~/sowuu/personal/note/<folder>` via `sowuu scan --create-index` with inward symlinks at `$HOME/<folder>` (preserving every subfolder and filename from `--no-sowuu`), raw agent logs in `~/.claude`, `~/.codex`, and `~/.kimi-code` are collected by `agent-sessions`, and kept web pages are collected by `personal-sources` across chronological stages.

## What a comparison needs to be fair

Both sides must be given the same world, so a run records the harness commit that built it and `compare` refuses two
different ones. It also refuses two judge models, warns when a truth list changed, and marks a set saved before the
harness version was recorded as unverified. `node scenarios/matters/run.ts check` refuses a page about the person whose
two versions differ in anything but naming Sowuu. The folder takeover check in `test/fixtures.test.ts` proves every file
of the plain home exists in the Sowuu home under the same name; it needs macOS, a built command line program, and
`claude` on the PATH, so a plain test run skips it. Run it before a measurement campaign.

Three things the comparison does not control, to keep in mind when reading a table:

- The judge sees the commands the agent ran, so it always knows which side it is grading.
- `time, s` is the agent's own duration, which moves with how many runs shared the machine (`parallel`, now recorded).
- Setting up a Sowuu world installs the program's production dependencies with `pnpm install --prod --prefer-offline`,
  which uses this computer's package store and may reach the registry for anything not cached. This is the only part
  that touches something outside the trial, it happens before any agent starts, and no trial can reach the network
  other than the local web server.

## Run

```sh
# Validate all fixtures and truth lists (no model calls)
node scenarios/matters/run.ts check

# Dry-run world setup for one version (no model calls)
node scenarios/matters/run.ts --sowuu /path/to/built-sowuu --person all --dry-run

# Run a built Sowuu checkout (2 repeats across all people or one person)
node scenarios/matters/run.ts --sowuu /path/to/built-sowuu --person devon --repeat 2
node scenarios/matters/run.ts --sowuu /path/to/built-sowuu --person all --repeat 2 --label baseline

# Run without Sowuu (plain agent baseline)
node scenarios/matters/run.ts --no-sowuu --person all --repeat 2 --label no-sowuu

# Compare two or more labeled runs person by person
node scenarios/matters/run.ts compare no-sowuu baseline

# Re-judge saved runs with another judge model without re-running the fresh agent
node scenarios/matters/run.ts rejudge baseline --judge codex:gpt-6.3-astra
```

Default fresh agent: `claude:claude-sonnet-5-6` (`--effort high`). Default judge: `claude:claude-opus-5-5`.
Override with `--agent`, `--effort`, and `--judge`. Results are saved under `<repo>-matters` (or `--out`). Re-running skips already completed request-repeat files with matching truth hash and models unless `--force` is passed. Each verdict records the model that actually answered (`judgeOutcome.actualModel`), and `compare` refuses to combine verdicts from different judge models into one table. If a judge refuses a request under model safeguards, the run is saved as `not_judged` with the refusal reason and request ID without retrying or altering the prompt.
