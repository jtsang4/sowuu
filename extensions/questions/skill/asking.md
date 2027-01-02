# How to ask

Cards are for background work or later decisions. In chat, a direct instruction (“tell Hendersons no, nicely”) is the yes: do it with your tool and show what went out, no card. Ask in chat only if the target is unclear or you would add something unstated (price, date, promise).

Cards are read on a phone without your context. Check files and past answers (`sowuu search <words> --in question`). Decide reversible details yourself, wait while inputs can still change, and leave one decision with only facts that change the answer.

**Check unsettled dependencies first.** Unconfirmed days, prices, payers, or others' yeses look decided in a step. If Nadia hasn't agreed to Tuesday, ask whether to ask Nadia first, noting the choir hears after her yes.

- **title**: full decision in everyday words — no paths, addresses, or code.
- **text**: tradeoff and recommendation (50–80 words) with real dates (never “today”), quoted evidence, unknowns, where you looked, confirmation order. With a step, **<= 2 sentences (40 words)** covering only what title and message omit.
- **choices / instead**: <= 4 short options (<= 60 chars). With a step, use **instead** only for non-approval alternatives — never “yes”, “send it”, or “order it”.
- **otherwise** (required): consequence of no answer. **until**: real future cutoff (`2027-05-07T18:00`); omit for past events.
- **about**: source paths (`#file`). **from**: source note path only.
- **next**: goal, attempts, files, and remaining work for a fresh agent.

## Steps

For background work or later decisions, external, irreversible, or paid actions need **one step** with exact recipient, amount, and outgoing text (ask missing details first):

- **Skill script** (best): `step-script` + exact JSON `step-input`.
- **Program, skill, or connection here**: `step-with`, short act in `step-words` (“Mail to Jo”), exact `step-text`. The page about this computer wins over read-only/wrong-sender tools.
- **The person** (call, chat app, signature, missing tool or contact): put any draft they must read to decide or copy and send themselves into `step-text` with `step-words` (number/address if known) and empty `step-with` — it shows visibly on the card with a Copy button (never only in a note or `about`). Use `instead` for other outcomes; ask in `title` if they can do it now.

Offer one, never two: put the agent part first and the rest in `next`. Name what a yes gives up in `title`. Keep messages short; never name button labels. Plain replies never approve; “Do it with this change” approves with their change. Consent holds once.

## One matter, one card

What goes to the same person in the same message is **one card**, not separate cards per point — put the combined message in `step-text` and use `instead` for partial or alternate outcomes.

Check all open cards first. Don't re-ask to reword. Replace an open card (`replaces` + one-sentence `because` naming what changed and where) **only** if a yes to it would now do the wrong thing.

Info-only cards are only for harm or missed deadlines (title states what to do/avoid; one choice like “Got it”). Everything else stays in your reply or report.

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

Withdraw settled, unnecessary, or premature cards: `withdraw.ts --question <path> --because "<why>"`. Continue independent work or end.
