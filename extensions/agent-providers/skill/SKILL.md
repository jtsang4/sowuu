---
name: agent-providers
description: Gives a task to the coding agent that the user has set up on this device, such as Claude Code, Codex, or Antigravity, and gets its answer. It is for extensions and programs that run without an agent. Do not use it for work that you can do yourself.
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

## Get an answer that code can read

```sh
sowuu run <directory of this skill>/scripts/run.ts --task "Find the note about the invoice" --schema '{"type":"object","properties":{"path":{"type":"string"}},"required":["path"],"additionalProperties":false}'
```

The answer is then JSON. List every property in `required` and set `additionalProperties` to `false`, because Codex
refuses other schemas. Check the values before you use them, as with everything that a model says.

## What the agent can do

The default is **limited**. The agent can find and change files in the context directory. Say what it may change.
It is asked to leave a question in its answer before sending anything, spending money or doing something irreversible.
Show that question to the user. With `--schema`, leave room for it in the answer.

- **Claude Code** has file tools in the working directory, without a shell or web access.
- **Codex** can also read other local files, search the web cache and run programs. Its sandbox denies commands
  network access and writes outside the working directory, including to temporary directories.
- **Antigravity and Pi** refuse limited runs. On Windows, limited runs need the agent's executable, and Codex needs MXC.
- `--directory` can narrow the working directory to a subdirectory. Use files directly, including `LIST.md`.
  On macOS the Codex sandbox blocks even `sowuu search` and `sowuu read`. Pass missing material in the task.
- The agent's usual hooks, plugins and MCP servers are left out. Device exceptions below and administrator settings
  can still run code outside these limits. Only authored content has a full history. Other programs can act on file changes.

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
definition per line. `enabled_tools` selects the tools and `approve` lets them run without a prompt. Omitting the
selection can expose every tool. Trust the server itself, since it runs outside the limits even at startup. Keep
secrets out of these settings, which appear in process arguments. Clear them with `claudeMcp= claudeAllow=` or `codexMcp=`.

Antigravity is only started as its own program. Its login must not be used anywhere else, and one account is for one person:
the [terms of Google](https://antigravity.google/terms) permit no more.
