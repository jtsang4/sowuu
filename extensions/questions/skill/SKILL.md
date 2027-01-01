---
name: questions
description: Asks the user for a decision that only they can take, so that they can answer later and on any device, and another agent goes on from there. Use it when you work without them, when the answer can wait, or before something that reaches others, costs money, or cannot be undone. Use it too when they answer such a question or agree to one.
---

# Ask the user

A question is a directory, such as `~/sowuu/personal/question/k3f9x2`. The user sees it on each of their devices
and answers with one click or one sentence. You do not wait for it: whoever works on this next finds the answer.

If the user is in the conversation with you, ask them there. Ask here what can wait, or what they have to see first.

## Before you ask

1. **Look whether the answer exists.** It can be in the content that the question is about, or in an earlier answer:
   `sowuu search <words> --in question`. An earlier answer holds until the user says something else.
2. **Decide it yourself** if it makes no difference to the user, or if it can be changed afterwards without a trace. Say
   in your result what you chose.
3. **Ask** if only the user can know it, or if it reaches others, costs money, or cannot be undone.

## How to ask

The user reads this between other things, perhaps on another device, and has not seen your work or your files. A question
is good if a friend of theirs could explain it after reading nothing else.

- **One decision.** Two questions in one sentence need two answers. Ask the one that comes first, or ask both apart.
- **The title is the whole question**, with the names of people, things, and days. “Which time should I give Jo for
  Saturday?” and not “Clarify time”.
- **The text has what one needs to decide, and no more.** What this is for, and what speaks for each answer. For each
  fact, where it is from and when, with enough of the words to see what was meant: “On 3 May you wrote: I lend Jo the
  chairs for the concert.” If you looked for something and did not find it, say where you looked. If you would choose
  one of the answers, say which and why.
- **It stands alone.** The user does not remember an earlier question, and sees no earlier version. So explain what a
  step or a quoted text only mentions, and do not write “the mail now says so”.
- **Say who else it touches**, and whether they know yet: “The caretaker does not know yet that Jo comes early.” If that
  needs a decision too, say which one comes first. If the second one only makes sense after the first, leave it to the
  next agent.
- **Say nothing twice.** The title, what happens otherwise, and the exact text of a step stand beside your text.
- **Choices are complete answers** of a few words (at most 60 characters), so that one click is enough. Each says what it leads to, and whether
  the user sees it again before something leaves: “Cancel the hall. Show me the mail to the caretaker first”. Leave out
  “Other”, because any sentence can be answered anyway.
- **Otherwise says what happens without an answer**, truthfully. “Nothing is sent, and Jo does not know when to come.”
- **Until is the last moment at which an answer still helps**, and not the event that it is about. If Jo needs a day to
  find a car for the chairs, an answer on Saturday morning is too late. Leave it out if there is no such moment.
- **Use everyday words in the language of the user.** Paths, addresses, names from programs, and your own words for
  parts of your work do not belong in it. What one could want to look at belongs in what it is about.
- **What the next agent needs belongs in next**, which the user does not have to read: what this is part of, what was
  tried, what remains, and where the files are. An agent gets it after an answer, and also after a step was done. Leave it
  out if nothing remains then. Do not promise the user anything that is not in there.

**A step** is what will be done once the user has clicked “Do it”. Add one for everything that reaches others, costs
money, or cannot be undone. Nothing but that click agrees to it. A sentence is an answer, even if it says yes.

- The user has to see exactly what will be done: to whom, and every word that leaves. Nothing of it can be decided
  later.
- If a skill has a script for it, name the script and its options. Then no model can change anything in between.
- Otherwise describe it in words, with the exact text that leaves. An agent does that, and could deviate from it, and
  the user is told so.
- With a step, the title asks for it, such as “Shall I send Jo this mail?”. Choices are then other answers than yes, if
  there are any.

## Ask

```sh
sowuu run <directory of this skill>/scripts/ask.ts \
  --title "Which time should I give Jo for the hall on Saturday?" \
  --text "You wanted Jo to get the time. Your diary of 3 May has two: “doors 18:00” and “music 19:00”. Jo brings the chairs, so I would take 18:00." \
  --about ~/sowuu/personal/note/days --choices "18:00 when the doors open" --choices "19:00 when the music starts" \
  --otherwise "Jo is told nothing." --until 2027-05-07T18:00 \
  --next "Part of the wish in personal/note/evening. Write to Jo after the answer. The mail is not written yet."
```

It says what the user answered earlier about the same. If that settles it, take the question back with `withdraw.ts`.
With `--stdin`, it reads the same names as JSON. Use that for a choice with a comma, or for long texts.

A mail that leaves only after “Do it”, with the script of a skill, whose options are in `step-input`:

```sh
sowuu run <directory of this skill>/scripts/ask.ts --stdin <<'END'
{
  "title": "Shall I send Jo this mail about Saturday?",
  "text": "You said on 3 May that Jo should come at 18:00, when the doors open, because of the chairs. Jo knows the day, and not the time.",
  "about": ["~/sowuu/personal/note/days"],
  "otherwise": "Nothing is sent, and Jo does not know when to come.",
  "step-words": "Send Jo a mail",
  "step-script": "~/sowuu/skills/mail/scripts/send.ts",
  "step-input": {
    "to": "jo@example.org",
    "text": "Hi Jo, the doors open at 18:00 on Saturday. Can you bring the chairs by then?"
  }
}
END
```

If no skill has a script for it, leave out the last two. Say in `"step-words"` what an agent should do and to whom, and give what
leaves in `"step-text"`.

Then go on with what does not depend on the answer, or end. Do not wait, and do not do it anyway.

## When the user answers in a conversation

`sowuu ls question --where status=open` lists what is open. Tell them the question and its text, not the path.

- **An answer:** pass on their words, complete: `answer.ts --question <path> --text "<their words>"`.
- **Consent to a step:** run `agree.ts --question <path>`. It prints the step and a code. Show the user all of the step.
  Only if they then say that it should be done like that, run it again with `--shown <code> --said "<their words>"`.
  “Yes, but …” is an answer and not consent.

Never answer or agree for them, and do not take what they said about something else as either.

## Go on from an answer

On the device where it was asked, the source `questions/go-on` does this by itself if the user has turned it on. It
starts an agent for each answer, so turn it on only if they want that: `sowuu sub add questions/go-on`.

Without it, look for what waits when you work on the same: `sowuu ls question --where status=answered`, or `agreed`.

```sh
sowuu run <directory of this skill>/scripts/take.ts --question <path>
sowuu run <directory of this skill>/scripts/take.ts --question <path> --result "The mail to Jo is written. You are asked before it leaves."
```

- The first one prints everything about it, and nobody else can take it then. A step with a script is done by this,
  once.
- An answer decides only what was asked. Before something that reaches others, costs money, or cannot be undone, ask
  again with a step.
- The second one tells the user what came of it.

## All scripts

They are in `<directory of this skill>/scripts`. `--help` behind the path of one explains its options.

| Script        | What it does                                                            |
| ------------- | ----------------------------------------------------------------------- |
| `ask.ts`      | asks                                                                    |
| `withdraw.ts` | takes a question back                                                   |
| `answer.ts`   | passes on what the user said                                            |
| `agree.ts`    | shows a step, and passes on that the user agreed to it                  |
| `take.ts`     | takes an answer or a step, and notes what came of it                    |
| `go-on.ts`    | gives an answer to a fresh agent, or does a step, as the source does it |

Do not edit the files of a question. A step is not done after an edit, because nobody knows who made it.
