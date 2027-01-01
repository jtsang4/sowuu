---
name: todo
description: Tasks and projects, for users who keep them here or ask for one. Use it to record a task, to choose and claim one before you work on it, to note progress, to finish it, or to say what is due.
---

# Work on tasks and projects

Each task is a directory, such as `~/sowuu/personal/todo/k3f9x2`, and each project one such as
`~/sowuu/personal/project/p7m2qa`. The lists print these paths, and every command takes them.

## Do a task

Find one, read it, claim it before you start, and finish it:

```sh
sowuu ls todo --where status=open
sowuu read ~/sowuu/personal/todo/k3f9x2
sowuu run <directory of this skill>/scripts/claim.ts --task ~/sowuu/personal/todo/k3f9x2
sowuu run <directory of this skill>/scripts/note.ts --task ~/sowuu/personal/todo/k3f9x2 --text "What you found or did"
sowuu run <directory of this skill>/scripts/done.ts --task ~/sowuu/personal/todo/k3f9x2
```

- If `claim.ts` says that somebody has the task, choose another one, or ask the user. Do not work on it.
- If you cannot finish it, leave a note that says why, and give it back with `release.ts`.
- The notes of a task are files in `notes/` in its directory. Read them before you continue the work of somebody else.

## Record a task

Search first, because it may exist. Only the title is required:

```sh
sowuu search login --in todo
sowuu run <directory of this skill>/scripts/add.ts --title "Fix the login" --description "It fails after an hour" --project ~/sowuu/personal/project/p7m2qa --due 2027-01-31 --tags bug,web
```

It prints the path of the new task.

## Find

```sh
sowuu run <directory of this skill>/scripts/due.ts --within 7
sowuu ls project
sowuu ls todo --where status=open --where project=~/sowuu/personal/project/p7m2qa
```

`due.ts` lists what is late, or due in the next days. The `status` of a task is `open`, `doing`, `done`, or `canceled`,
and that of a project `active` or `archived`.

## All scripts

They are in `<directory of this skill>/scripts`. `--help` behind the path of one explains its options.

| Script                                    | What it does                                                         |
| ----------------------------------------- | -------------------------------------------------------------------- |
| `add.ts`                                  | records a task                                                       |
| `claim.ts`, `release.ts`                  | takes a task, or gives it back                                       |
| `note.ts`                                 | adds a note                                                          |
| `done.ts`, `cancel.ts`, `reopen.ts`       | finishes a task, gives it up, or opens it again                      |
| `edit.ts`                                 | corrects the title, the description, the project, the date, the tags |
| `due.ts`                                  | lists what is late or due soon                                       |
| `add-project.ts`                          | records a project                                                    |
| `edit-project.ts`                         | corrects the title or the description of a project                   |
| `archive-project.ts`, `reopen-project.ts` | puts a project away, or brings it back                               |

Change tasks and projects only with these scripts, not in their files. Only a script can stop two agents from taking the
same task.
