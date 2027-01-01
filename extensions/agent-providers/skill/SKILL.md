---
name: agent-providers
description: Let an extension or a program give a task to the user's coding agent. Not for work that you can do yourself.
---

# Let an agent do something

An extension that works in the background has no agent that could read, compare, and decide. This script starts one. It
finds its way in the user's context by itself, so the task only has to say what the result should be:

```sh
sowuu run <directory of this skill>/scripts/run.ts --task "Which notes of this week need a follow-up? Give the path of each, and why."
```

It prints the answer and nothing else. The task can also come from the standard input, which has no limit in length:

```sh
sowuu run <directory of this skill>/scripts/run.ts --rights limited --minutes 4 < task.txt
```

## Find out first whether it can start

Work that starts by itself should not fail each time for a reason that was there from the beginning. Ask when the user
sets it up, and again before a run that is due:

```sh
sowuu run <directory of this skill>/scripts/run.ts --rights limited --check
```

It starts no agent and calls no model. It fails with the reason that the run itself would have, and what the user can do:
no agent, one without limits, an old version, a provider that limited rights cannot use, or no login. With full rights, it
only looks for the agent. An unsupported model, limits on use, and an unreachable provider show only in a run. Use the same `--rights` and
`--directory` as for the run, because the answer depends on them.

In a collector, throw that reason as `Unavailable`. Then `sowuu status` and the app show it under what waits for the user, on all
devices of the user, until the work succeeds. In a conversation, tell the user.

## Get an answer that code can read

```sh
sowuu run <directory of this skill>/scripts/run.ts --task "Find the note about the invoice" --schema '{"type":"object","properties":{"path":{"type":"string"}},"required":["path"],"additionalProperties":false}'
```

The answer is then JSON. List every property in `required` and set `additionalProperties` to `false`, because Codex
refuses other schemas. Check the values before you use them, as with everything that a model says.

## What the agent can do

The default is **limited**: the agent can change only the user's content in the context directory, and asks in its answer
before anything else, such as sending a message. Show that question to the user. With `--schema`, leave room for it in
the answer. Say in the task what it may change.

- **It can change** files in `personal` of the context directory, or in the `--directory` inside it. What it changes there
  reaches the user's other devices. It cannot change hidden files, `skills`, `AGENTS.md`, `CLAUDE.md` and the like, because
  whoever works there next would follow them. If such a file appears in that place all the same, it gets a name that begins
  with `set-aside-`, and the answer says so, or the standard error output with `--schema`. Tell the user.
- **Claude Code can read** only the working directory. It has no shell and no web access.
- **Codex can read all files of the user**, also outside of Sowuu, such as keys. It can run programs, without network
  access, and search the web. What it reads goes to its model provider, and it could write it into a note.
- **Codex can use the commands of `sowuu` that only read**, such as `sowuu search` and `sowuu changes`. Claude Code searches
  the files itself. Pass it what it would not find.
- **Antigravity and Pi** refuse limited runs, and so do old versions of Claude Code and Codex. On Windows, limited runs
  need the agent's executable, and nobody has tried Codex there.
- **The agent's own settings do not count**: no hooks, plugins, skills and MCP servers. Only the address and the model of
  the user's provider are taken from there, so that content goes nowhere else. If the provider needs more, such as a key,
  a proxy or Bedrock, the limited run is refused.
- **The user's approved page for agents** (`sowuu agents`) is included read-only in limited runs when active on this
  device, marked as the user's own words. Edits made during background work wait for approval and do not take effect on
  their own. Nothing is included when no page is active or after it is withdrawn.
- Settings of an administrator still apply, and can allow more.

`--rights limited` requests these limits even on a device set to full. **`--rights full` lets the agent act as the user**
in any directory, with its usual tools and settings, without asking. Use it only with the user's consent.

In either case, what the agent reads can mislead it and can go to the model provider. A run counts towards the user's
limits and keeps no session. Give it just what it needs.

## Set up

The user chooses in the settings of the extension **Agent providers**, or on the command line. This applies to one device, because the
login does too:

```sh
sowuu ext set agent-providers                  # what is chosen here
sowuu ext set agent-providers agent=codex      # claude-code, codex, antigravity, or pi
sowuu ext set agent-providers model=<name>
sowuu ext set agent-providers rights=limited   # or full
```

Without a choice, it uses the first one that is installed. If it is not logged in, the error says what the user has to do.

The user can let a limited run use a particular MCP tool. For example, for an installed server called `mailbox`
that offers `lookup`, use the line for the chosen agent:

```sh
sowuu ext set agent-providers 'claudeMcp={"mcpServers":{"inbox":{"command":"mailbox"}}}' claudeAllow=mcp__inbox__lookup
sowuu ext set agent-providers 'codexMcp=mcp_servers.inbox={command="mailbox",enabled_tools=["lookup"],default_tools_approval_mode="approve"}'
```

Claude Code takes `--mcp-config` JSON and comma-separated names for `--allowedTools`. Codex takes one `-c` server
definition per line. `enabled_tools` selects the tools and is required, and `approve` lets them run without a prompt.
Allow a tool that only reads: whatever it can send, it sends without a question. Trust the server itself, since it runs outside the limits even at startup. Keep
secrets out of these settings, which appear in process arguments. Clear them with `claudeMcp= claudeAllow=` or `codexMcp=`.

Antigravity is only started as its own program. Its login must not be used anywhere else, and one account is for one person:
the [terms of Google](https://antigravity.google/terms) permit no more.
