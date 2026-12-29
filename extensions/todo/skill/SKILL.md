---
name: todo
description: Tasks and projects that the user shares with their agents. Use it to record a task, to choose and claim one before you work on it, to note progress, to finish it, or to say what is due.
---

# Work on tasks and projects

A task is `<space>/todo/<id>` and a project `<space>/project/<id>`. A task has a `status`, which is `open`, `doing`,
`done`, or `canceled`, and can have a `project`, a `due` date, and `tags`. Its text is the description.

## Find

```sh
sowuu ls todo --where status=open
sowuu ls todo --where project=sowuu://personal/project/k3f9x2
sowuu ls project
```

What is due in the next seven days, and what is late:

```sh
sowuu run <directory of this skill>/scripts/due.ts --within 7
```

## Do one

Claim a task before you start, so that no other agent takes it. Then say what you found or did, and finish it:

```sh
sowuu act <address> claim
sowuu act <address> note text="What you found or did"
sowuu act <address> done
```

- If `claim` fails, another agent has the task. Choose another one, or ask the user.
- If you cannot finish it, run `release` and leave a note that says why.
- Notes are in `notes/` beside `index.md`. Read them before you continue the work of somebody else.
- Do not write `status` or `assignee` yourself. Only an action can stop two agents from taking the same task.

## Record one

Search first, because the task may exist. `project` is the address of a project, and `due` is a date:

```sh
sowuu search login --in todo
sowuu act todo create title="Fix the login" description="It fails after an hour" due=2027-01-31
sowuu act project create title="Website"
```

`sowuu types todo` explains every action and its input. To correct the title, the text, or a field, use `edit`.

With MCP only, `act` does the same: the address or the type is the `target`.
