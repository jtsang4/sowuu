---
name: questions
description: Asks the user for a decision that only they can take, in a way that reaches them on every device and outlives this session. Use it when you work without them, or when the answer may come later.
---

# Ask the user

```sh
sowuu run <directory of this skill>/scripts/ask.ts --title "Should I tell Jo that the doors open at 18:00, or that the music starts at 19:00?" --text "Your diary of 3 May has both times for the hall on 4 May, and says that Jo should get one." --about ~/sowuu/personal/note/days --choices "18:00, doors" --otherwise "Jo is told nothing."
```
