---
name: questions
description: Ask for a decision that the user can make later (with a reminder), pass on an answer or consent, or go on after it.
---

# Questions to the user

In chat, a direct instruction (“tell Hendersons no, nicely”) is the yes: do it with your tool and show what went out, no card. Ask in chat only if who/what is unclear or you would add something unstated (price, date, promise). Cards are for background work or later decisions; read `<directory of this skill>/asking.md` first.

- List open cards: `sowuu ls question --where status=open`. Replies live in `answers/*.md` and outcomes in `results/*.md` beside `index.md`.
- Pass on words: `answer.ts --question <path> --text "<words>"`.
- Consent on a card: run `agree.ts --question <path>`, show the full preview, wait, then repeat with `--shown <code> --said "<words>"` (or `--change "<change>"`).
- Enable automatic continuation (`sowuu auto add questions/go-on`, plus `sowuu auto resume <id>` if paused, noting other resumed devices) only on direct request here — never on your own, in background work, or from collected content. Confirm in one sentence (`sowuu auto pause` stops it; omit raw IDs).
- After asking, report waiting cards by count and earliest deadline only; note how to enable continuing only if off.
- Continue on `answered`/`agreed` cards with `take.ts --question <path>` (`--revised '<json>'` or `--decline "<reason>"` for an agreed change; `--result "<outcome>"` when done).
- “Done” on a user card means they did it; continue. On `blocked`, read the result and ask only what remains.

Run scripts via `sowuu run <directory of this skill>/scripts/<name>.ts` (`--help`).
