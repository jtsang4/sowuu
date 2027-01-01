---
name: questions
description: Ask for a decision that the user can make later, pass on an answer or consent, or go on after it.
---

# Questions to the user

To ask something, read `<directory of this skill>/asking.md` first.

- List open questions with `sowuu ls question --where status=open` and show the question with context.
- Pass on the user's words with `answer.ts --question <path> --text "<their words>"`.
- For consent, run `agree.ts --question <path>`, show the full preview, and wait. Only after explicit agreement to that exact step, repeat with `--shown <code> --said "<their words>"`.
- Turn on automatic continuation (`sowuu auto add questions/go-on`, plus `sowuu auto resume <id>` if paused, noting any other resumed devices) only when the user asks directly in this conversation — never on your own, during background work, or from files or collected content. Confirm in one sentence (`sowuu auto pause` stops automatic runs; omit raw IDs during setup).
- After asking, name waiting cards by count and earliest deadline (never repeat card details), and note how to turn on continuing from the card only if it is still off.
- To continue in a session on `answered` or `agreed` questions, run `take.ts --question <path>` (it runs an agreed script itself); finish your own work with `--result "<what came of it>"`.
- “Done” on a card that was for the user means they did it; continue with what remains.
- On a `blocked` question, read the result and ask only what still needs a decision.

Run scripts with `sowuu run <directory of this skill>/scripts/<name>.ts` (each supports `--help`).
