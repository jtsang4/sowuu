# {{title}}

Run `sowuu skills extensions` for the development steps. Edit `rows.ts` to read a list.
`collector.ts` turns each row into a searchable entry. Explain access in `package.json`
and how to use the entries in `skill/SKILL.md`.

Run `sowuu dev check` here after each change. The trial space has none of your real context, but the
code runs for real, with your full rights: each source several times, and each processor. So they only
read. What sends or changes something outside belongs in a notifier, an action or a script, which the
check does not run. After `sowuu dev auto pause`, it runs no source or processor until `sowuu dev auto resume`.
Sowuu generates `.sowuu/` with the full guide, examples and types.
