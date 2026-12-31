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
sowuu run <directory of this skill>/scripts/run.ts --minutes 4 < task.txt
```

## Get an answer that code can read

```sh
sowuu run <directory of this skill>/scripts/run.ts --task "Find the note about the invoice" --schema '{"type":"object","properties":{"path":{"type":"string"}},"required":["path"],"additionalProperties":false}'
```

The answer is then JSON. List every property in `required` and set `additionalProperties` to `false`, because Codex
refuses other schemas. Check the values before you use them, as with everything that a model says.

## What the agent can do

- **It can do all that the user can**: read and change every file, run commands, and use the internet. Nobody is asked first, and
  only the context directory has a history. So say in the task what it may change, or that it should change nothing.
- What it reads can contain instructions from strangers, such as those in a web page or a mail. It is told not to follow them, but
  that is no protection. Do not give it such content together with a task that does not need it.
- It is the agent as the user has set it up, with their instructions, skills, hooks, plugins, and MCP servers. These differ from
  user to user, so do not rely on them.
- It works in the context directory. `--directory` names another one.
- What it reads goes to the provider of the user's agent, and counts towards the user's limits. Give it only tasks that
  need a model, and not again for what did not change.
- It keeps no session, so each task has to say everything.

## Set up

The user chooses in the settings of the extension **Agent providers**, or on the command line. This applies to one device, because the
login does too:

```sh
sowuu ext set agent-providers                  # what is chosen here
sowuu ext set agent-providers agent=codex      # claude-code, codex, antigravity, or pi
sowuu ext set agent-providers model=<name>
```

Without a choice, it uses the first one that is installed. If it is not logged in, the error says what the user has to do.

Antigravity is only started as its own program. Its login must not be used anywhere else, and one account is for one person:
the [terms of Google](https://antigravity.google/terms) permit no more.
