---
name: todo
description: Tasks and projects, for users who keep them here or ask for one. Use it to record a task, to claim one before you work on it, to note progress, or to finish it.
---

# Work on tasks and projects

Change them only with these scripts, not in their files. Only a script can stop two agents from taking the same task.

```sh
sowuu ls todo --where status=open    # late and dated ones first. Add --where project=<path> for one project
sowuu run <directory of this skill>/scripts/claim.ts --task <path>    # before you start
sowuu run <directory of this skill>/scripts/note.ts --task <path> --text "What you found or did"
sowuu run <directory of this skill>/scripts/done.ts --task <path>
sowuu run <directory of this skill>/scripts/add.ts --title "Fix the login" --description "It fails after an hour" --project <path> --due 2027-01-31 --tags bug,web
```

- If `claim.ts` says that somebody has the task, choose another one, or ask the user. Do not work on it.
- If you cannot finish it, leave a note that says why, and give it back with `release.ts`.
- `sowuu read <path>` shows the task and its notes. Read them before you continue the work of somebody else.
- Search before you add one, because it may exist. Only the title is required.
- The `status` of a task is `open`, `doing`, `done` or `canceled`, and that of a project `active` or `archived`.

In the same directory are `edit.ts`, `cancel.ts` and `reopen.ts` for tasks, `due.ts` for what is late or due within some
days, and `add-project.ts`, `edit-project.ts`, `archive-project.ts` and `reopen-project.ts`. `--help` explains each.
