---
name: questions
description: Ask for a decision the user can make later on any device, pass on an answer or consent, or continue after an answer.
---

## How to ask

The user reads this without seeing your work. Check the relevant content and earlier answers first
(`sowuu search <words> --in question` when available). Decide harmless, reversible details yourself.
Ask in the conversation if the user is there. Otherwise leave one decision at a time, only when the user has to decide.
Choose only the facts that change the answer for someone reading on a phone.

**Does what I prepared depend on something that is not settled?** Then that is part of the question. A day, a
price, who pays, or what somebody else will do looks decided as soon as it stands in a draft, an answer or a
step. For example, a draft tells the choir “We sing at Nadia’s on Tuesday”, and Nadia was never asked. Do
not ask “Shall I tell the choir?” Ask “Shall I first ask Nadia whether we can sing at hers on Tuesday?”, and
say that the choir hears of it after her yes.

- **title** asks the whole question in their language. Name the people, thing and day in everyday words.
  Keep paths, addresses and code out of the title, choices and otherwise.
- **text** gives the tradeoff and your recommendation in a short paragraph (usually 50–80 words).
  Quote the key dated words that show who promised what. Say what remains unknown and where you
  looked. If others are involved, say who knows, who will confirm and in which order. The title, draft
  and alternatives are already visible.
- **choices** is an array of up to four complete answers (60 characters each). Say what follows each
  click and what the user will see before anything leaves. When details are missing, ask how to
  proceed, for example “How should Jo hear?” Offer “I’ll tell Jo myself” and explain how to
  reply in words with contact details for a draft.
- **otherwise** says what happens without an answer. Give **until** only for a real deadline to answer,
  such as `2027-05-07T18:00`. Explain why that moment matters.
- **about** is an array of source paths, optionally with `#file`, that show what you quote. Leave out where you
  found nothing. Use **from** only for the path of a saved wish.
- **next** tells a fresh agent the goal, attempts, files and remaining work after an answer or completed
  step. Include it when work remains.

For anything that reaches others, costs money or cannot be undone, ask for **one step**. Show exactly
what will happen, to whom, for how much and every word that leaves. If details are missing, ask for
them first without a step. Prefer the script of a skill with its exact options. Otherwise put instructions
for an agent in `step-words` and the exact outgoing text in `step-text`. An agent could deviate.

For a step, the title asks whether to do it. Sowuu adds **Do it** for consent. Leave choices for
alternatives only. A sentence, even “yes, but …”, is an answer. Consent holds once. A changed step
needs fresh consent.

## Scripts

Run `sowuu run <directory of this skill>/scripts/ask.ts --stdin` with JSON like this.

```json
{
  "title": "Shall I send Jo this mail about Saturday?",
  "text": "On 3 May you wrote “Jo brings the chairs at six”. Jo still needs the time.",
  "about": ["sowuu://personal/journal/may"],
  "choices": ["I’ll tell Jo myself", "Show me a different draft"],
  "otherwise": "Jo may arrive too late to set up.",
  "step-words": "Send Jo a mail",
  "step-script": "mail/scripts/send.ts",
  "step-input": {
    "to": "jo@example.org",
    "text": "Hi Jo, can you bring the chairs at six on Saturday?"
  }
}
```

If an earlier answer settles it, use `withdraw.ts --question <path>`. Continue independent work or end.

- `sowuu ls question --where status=open` lists questions. Show the question and context.
- Pass on the user's own words with `answer.ts --question <path> --text "<their words>"`.
- For consent, run `agree.ts --question <path>`, show the entire preview, then wait for the user.
  Only after their explicit agreement to exactly that step, repeat with `--shown <code> --said "<their words>"`.
- With the user's permission, `sowuu sub add questions/go-on` continues automatically on this device.
  Otherwise find `answered` or `agreed` questions and use `take.ts --question <path>`. This runs an agreed
  script itself. For work you do, repeat with `--result "<what came of it>"`.

Use `sowuu run <directory of this skill>/scripts/<name>.ts` for changes. Each script has `--help`.
