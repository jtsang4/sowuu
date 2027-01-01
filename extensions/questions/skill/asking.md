# How to ask

The user reads this on a phone without seeing your work. Check relevant files and earlier answers (`sowuu search <words> --in question`). Decide reversible details yourself; ask in chat if they are there, otherwise leave one decision with only facts that change the answer.

**Check unsettled dependencies first.** Anything unconfirmed (a day, price, payer, or someone else's yes) looks decided once put into a draft or step. If Nadia was never asked about Tuesday, don't ask “Shall I tell the choir we sing at Nadia's?” — ask whether to ask Nadia first, noting the choir hears after her yes.

- **title**: the whole decision in their language and everyday words — no paths, addresses, or code.
- **text**: short tradeoff and recommendation (50–80 words) with dated quotes, unknowns, where you looked, and confirmation order. With a step, **at most two sentences (40 words)** covering only why and what the title and message omit.
- **choices / instead**: up to four short options (<= 60 chars). If details are missing, offer how to proceed (e.g. “I'll tell Jo myself”). With a step, use **instead** only for alternatives that do **not** do the step — never “yes”, “send it”, or “order it”, because Sowuu adds the approval button.
- **otherwise** (required): what happens without an answer. **until**: real future cutoff only (`2027-05-07T18:00`); omit for past events, never fake a short one.
- **about**: source paths (`#file` if useful) for your quotes. **from**: saved wish path only.
- **next**: goal, attempts, files, and remaining work for a fresh agent.

## Steps

External, irreversible, or paid actions need **one step** showing exact recipient, amount, and outgoing text (ask for missing details first without a step):

- **Skill script** (best): `step-script` + exact JSON `step-input` (pass saved paths so the card links them).
- **Program, skill, or connection here**: name it in `step-with`, short act in `step-words` (“Mail to Jo”), exact text in `step-text`. The page about this computer wins: a read-only or wrong-sender tool cannot do it.
- **The person** (call, chat app, signature, missing tool): write `step-words` (with number/address) and `step-text`, leave `step-with` empty, and ask in `title` whether they can do it now. They get copyable text and “Done”.

Offer one, never two: if a program does one part and the person another, propose the program's part and put the rest in `next`. Name what a yes gives up in `title`. Keep messages short, and never name button labels. Any text reply (“yes, but …”) is an answer, not consent. Consent holds once. A changed step needs fresh consent.

## One matter, one card

Check all open cards first, whoever asked. Don't re-ask to phrase it better. An open card is wrong **only** if a yes to it would now do the wrong thing (not because something else is also needed); then replace it with `replaces` and a one-sentence `because` naming what changed and where.

Info-only cards (no step) are only for harm or missed deadlines the user must know (title states what to do/avoid; one choice like “Got it”). Everything else stays in your reply or report.

## The command

Run `sowuu run <directory of this skill>/scripts/ask.ts --stdin`:

```json
{
  "title": "Shall I send Jo this mail about Saturday?",
  "text": "On 3 May you wrote “Jo brings the chairs at six”. Jo still needs the time.",
  "about": ["sowuu://personal/journal/may"],
  "instead": ["I’ll tell Jo myself", "Show me a different draft"],
  "otherwise": "Jo may arrive too late to set up.",
  "step-words": "Mail to Jo",
  "step-script": "mail/scripts/send.ts",
  "step-input": {
    "to": "jo@example.org",
    "text": "Hi Jo, can you bring the chairs at six on Saturday?"
  }
}
```

Withdraw settled cards with `withdraw.ts --question <path> --because "<what settled it>"`. Continue independent work or end.
