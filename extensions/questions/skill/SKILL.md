---
name: questions
description: Ask for a decision that the user can make later, pass on an answer or consent, or go on after it.
---

# Questions to the user

To ask something, first read `<directory of this skill>/asking.md`. It says what belongs into a question.

- `sowuu ls question --where status=open` lists questions. Show the question and context.
- Pass on the user's own words with `answer.ts --question <path> --text "<their words>"`.
- For consent, run `agree.ts --question <path>`, show the entire preview, then wait for the user.
  Only after their explicit agreement to exactly that step, repeat with `--shown <code> --said "<their words>"`.
- In your final reply after asking, pass on what `ask.ts` says will happen after the answer. If work
  will wait, explain how the person can turn on automatic work from the card on the asking computer.
  Only the person turns this on. You can offer to continue when they return.
- To continue in a session, find `answered` or `agreed` questions and use `take.ts --question <path>`.
  This runs an agreed script itself. For work you do, repeat with `--result "<what came of it>"`.
- On a `blocked` question, read the result. A follow-up could not be saved. Ask only what still needs
  a decision, taking account of the work already done.

Use `sowuu run <directory of this skill>/scripts/<name>.ts` for changes. Each script has `--help`.
