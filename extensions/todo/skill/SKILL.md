---
name: todo
description: Tasks and projects, for users who keep them here, ask for one, or must not forget something by a date. Use it to record, claim, continue or finish one.
---

# Tasks and projects

Use only these scripts for changes. Without a shell, you may set `status: done` in a task's `index.md`
if the news proves it is done, adding one sentence saying why. Claim before starting so two agents
don't take the same task.

```sh
sowuu ls todo --where status=open    # overdue and dated first. Filter with --where project=<path>
sowuu run <directory of this skill>/scripts/claim.ts --task <path>
sowuu run <directory of this skill>/scripts/note.ts --task <path> --text "Progress"
sowuu run <directory of this skill>/scripts/done.ts --task <path>
sowuu run <directory of this skill>/scripts/add.ts --title "Fix login" --description "Fails after an hour" --project <path> --due 2027-01-31 --tags bug,web
```

- If claimed by someone else, leave it to them. Read the task and notes with `sowuu read <path>` before resuming.
- If you cannot finish, note why and give it back with `release.ts`.
- Search before adding. Only `--title` is required.
- Task status can be `open`, `doing`, `done` or `canceled`. Projects are `active` or `archived`.

Use `--help` with any script, including `edit.ts`, `cancel.ts`, `reopen.ts`, `due.ts`,
`add-project.ts`, `edit-project.ts`, `archive-project.ts` and `reopen-project.ts`.
