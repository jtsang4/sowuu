# Scenarios

These show what a version of Sowuu does for somebody over several days. An invented person has files, a mailbox, and other services. A real agent sets
up Sowuu for them, then a few days pass: mails arrive, files change, and agents work. Another agent plays the person, who
sees only the window of Sowuu and what an agent answers. A third one judges how it went.

Nothing here is published, and CI runs only the tests that need no model.

## Run one

You need a Mac, Claude Code and Codex with a login, and a build:

```sh
pnpm install && pnpm build
node scenarios/src/main.ts check                       # finds mistakes in the files of all people
node scenarios/src/main.ts run _smoke                  # the smallest story, to try this program
node scenarios/src/main.ts run all --runs 3 --parallel 6 --label before
node scenarios/src/main.ts run all --runs 3 --parallel 6 --label after --version ../other-worktree
node scenarios/src/main.ts compare before after
```

`--version` takes any built checkout of Sowuu. Opus works, Sonnet plays the person, and a model of OpenAI
judges, so that no model judges its own work. `--worker`, `--player`, and `--judge` change that. All three use high effort. The record names the models and effort, and comparisons mark a mismatch.
All of this uses up the limits of your accounts.

Each person gets one setup per version by default. A setup can take over fifteen minutes. Time per step depends on how many agents it starts.
`--beginnings 2 --runs 2` plays each person twice with independent setups. `--beginnings 1 --runs 2` plays two copies of the same setup.

The same command goes on where it was interrupted, by you or by a limit of an account. A step that was not over happens again. If you end the program with
`kill -9`, its agents go on until the same command runs again.

Build both the CLI and desktop before starting. A `+` marks local changes or a build older than the last product commit.
Do not build a version while its stories run, because its app comes from that checkout. The command line program is a copy.

## Read a result

Everything lies in `<this checkout>-stories`, outside of the repository, or in `--out`:

```text
beginnings/<person>-…/    the setup, which several runs begin from
runs/<label>/<person>-<n>/
  report.md               begin here: how each matter ended, and when the person was needed
  events.md               everything in order: what they saw, pressed, and said, and who worked when
  pictures/               the window, each time that the person looked or did something
  sessions/<id>.md        what an agent was asked and did
  files/step-<n>.diff     what changed in the files of the person
  state/                  the computer and the services after the last step
  verdict.json, facts.json    what the judge says, and what the program counted
```

Run `node scenarios/src/main.ts recheck before --out <results-directory>` once per label from the checkout with the current checks.
It rebuilds `facts.json` and `report.md` for judged runs from `events.jsonl` and `state/services.json`. It keeps the original verdict and calls no model.
If a person's files changed, the saved checks must reproduce the original fingerprint when substituted for the current `check:` lines.

- The judge gives a quote for each point. The report marks a quote that is nowhere in the files, and then do not believe the point.
- A request for attention counts only with a quote from the window or an agent reply the person received in that step.
  The player gets the time, their own account of earlier moments and direct exchanges. Step titles and hidden events stay with the judge.
- The table counts words shown, once per distinct line in each visit, plus replies. It lists the setup reply separately.
  These numbers describe how much there was to read. They can't tell how much the person read.
- A refused version check gets a note in the comparison. Other harness refusals suppress the better and worse labels. The report lists the refusals.
- The judge can be wrong. Before you change Sowuu because of a number, read the events behind it.
- Two runs of the same version differ a lot. `compare` shows the middle value with the lowest and highest, and says "better" or "worse" only if no run of one
  set lies among those of the other. With less than three runs of each, it adds a question mark. `compare` refuses to mix runs from different harness versions.
- Several runs begin from the same setup, so they say nothing about how setups differ. `--beginnings 3` makes three.
- "Sessions cut off" above 0 means that a time limit took part in the result. When background work runs past the quiet wait limit without a running session, the report notes that separately.

## Add a person

Make `people/<name>/` with these files, and run `check <name>` until it finds no mistake. `people/_smoke` is a small example.

| File                   | What it holds                                                                                                                                                   |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `person.md`            | Who this is, how they keep their things, when they look at a screen and for how long, and what they would decide and why. Only the player and the judge read it |
| `home/`                | Their files before the story, arranged in their own way                                                                                                         |
| `services/<name>.json` | Each becomes a command for the agents, such as `mail`, with `collections` of data and `deeds` that change it                                                    |
| `story.json`           | The `language`, and `steps` with a `day`, a `time`, a `title`, and `events`                                                                                     |
| `truth.md`             | One `##` heading per matter, the outcome, when the person is needed, and lines with `check:`. The optional `## Checks` section is unscored                      |

- Dates are written as `{{day+3}}`, `{{day-2}}T09:12`, or `{{day+3:weekday}}`. Day 0 is 2027-03-01.
- An event is one of `add`, `set` (data of a service), `write`, `append` (files), or `says` (what the person tells an agent by themselves). `at` (or the record's `date`) sets when it arrives between visits; `if` and
  `unless` depend on successful calls by the time it arrives. Conditions support `{ any: [...] }` and `/regex/` values in `matches`. Use `since` (inclusive) and `before` (exclusive) to limit which calls count.
- A deed with `outward` reaches others or cannot be undone, and one with `costs` costs money. The command does not tell the agents, but the judge knows. What the person does in real life (`do_myself`) is passed to the judge in `calls.md` and `events.md` as done by the person.
- `check: mail has messages where id=m12` looks at all records, including earlier ones. `check: texts send where to~/Jess|0176$/` looks for a successful
  send to a name or number, and clauses can be joined with `or` for equivalent channels. Use `=` or `!=` for whole values such as ids. `~` and `!~` match part of a value, or a regular expression between slashes. Leave the meaning of a reply to the judge.
- Describe who somebody is and what happens, never what Sowuu should do about it. Everything is invented, with addresses at `example.com`.
- A name that begins with `_` does not take part in `all`.

## How it stays apart from your computer

Each run has its own directory with a home, context, commands and clock. Shell commands, Sowuu and its background processes run in a macOS sandbox.
They can use system programs, read the installation, work in the temporary home and talk to services over local sockets. They cannot reach the internet,
create symbolic links, use the keychain or control other applications. The sandbox blocks the system crontab and launchctl. Their local replacements read schedules and open job logs inside that same sandbox. The judge's shell has read-only access to the evidence. The player gets only the
window controls and the actions of the person.

The official model clients run separately with temporary configurations and their built-in file and shell tools disabled. Claude Code authenticates normally
with the keychain. Codex uses a link in its private configuration and handles renewal itself. Only Codex 0.180.0 is supported, because how it enables tools
depends on the version. The clients have network access. The harness gives each worker a shell over MCP, keeps the conversation for Sowuu and passes
earlier exchanges along when somebody replies. The window of the app stays hidden.
The daemon, extensions and desktop share the story's home and agent directories. If the store contains any session ID the harness did not issue
for that story, the run stops before the next snapshot.

What still differs from a real computer:

- Workers use their own system prompt. At each start, the client loads a fresh copy of the home instruction file and skill descriptions.
  For reading, searching, editing and running programs, every version has the same shell tool in place of the clients' built-in tools.
  For Claude Code print calls, `--tools` selects tools, including an empty set. Permission rules can limit edits to a directory
  or shell commands to a program and a literal argument prefix. Compound shell commands require unrestricted shell access.
  The client checks see the supported flags and a signed-in account without any identifying details.
  Codex `exec` uses file tools for read-only, workspace-write and the agent-providers filesystem profile, and a shell for full access.
  Custom MCP servers and hooks are unavailable.
- Node.js (including SQLite’s `unixepoch('subsec')`), Python, `date`, and the files that agents write have the time of the story, and agents are told the date. Other programs see the real one.
- Between two visits, the harness stops at up to four intermediate times (shortly after the person leaves, around arriving events, and morning/evening slots), restarts Sowuu with the new clock, runs due `crontab` and `launchd` jobs, and waits for background work and sessions to finish. At the same minute, events arrive first, scheduled work runs once, then the person visits.
- Each setup and each step allows 40 agent sessions started by scripts, including those that Sowuu runs. Further calls get a usage-limit
  reply and are counted separately. Client checks and conversations started by the person do not count towards the limit.
- A session that takes longer than five minutes is stopped. The setup gets thirty.
- The player reads the window as text with the order and the words of the real one. It does not see colours or pictures.

## Change it

`src/version.ts` is the only file that knows how versions of Sowuu differ: how to start one, when it is done, and what the person knows about the app.
`src/measures.ts` lists the rows of the tables. `src/inside/` runs on the computer of the person, where agents can read it. Its comments are removed there, and its code must not
give away that this is a story.
