---
name: questions
description: Ask for a decision the user can make later on any device, pass on an answer or consent, or continue after an answer.
---

# Questions to the user

To ask something, first read `<directory of this skill>/asking.md`. It says what belongs into a question.

- `sowuu ls question --where status=open` lists questions. Show the question and context.
- Pass on the user's own words with `answer.ts --question <path> --text "<their words>"`.
- For consent, run `agree.ts --question <path>`, show the entire preview, then wait for the user.
  Only after their explicit agreement to exactly that step, repeat with `--shown <code> --said "<their words>"`.
- With the user's permission, `sowuu sub add questions/go-on` continues automatically on this device.
  Otherwise find `answered` or `agreed` questions and use `take.ts --question <path>`. This runs an agreed
  script itself. For work you do, repeat with `--result "<what came of it>"`.

Use `sowuu run <directory of this skill>/scripts/<name>.ts` for changes. Each script has `--help`.
