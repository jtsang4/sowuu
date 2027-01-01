# {{title}}, an extension for Sowuu

Sowuu keeps a person's long-lived context as Markdown files and gives it to their agents. This extension
adds something to it. `skill/SKILL.md` tells agents how to work with that.

Run `sowuu skills extensions` before you change anything. It says how to plan, try, and finish an extension,
and it fits the installed version. The complete guide is in `.sowuu/docs/extensions.md`.

```sh
sowuu dev check    # after each change. Uses a trial space, apart from the user's own context
sowuu dev pause    # stop automatic runs in this trial space until `sowuu dev resume`
```

`sowuu dev` writes the directory `.sowuu` with the guide, types, and examples. Do not edit or commit it.
