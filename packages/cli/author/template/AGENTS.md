# {{title}}

Run `sowuu skills extensions` for the development steps. Edit `rows.ts` to read a list.
`collector.ts` turns each row into a searchable entry. Explain access in `package.json`
and how to use the entries in `skill/SKILL.md`.

`sowuu dev check` runs in a separate trial space, without your real context or credentials,
but with your full rights: it compiles, checks types and skill, and runs sources (twice) and
processors for real (network, files outside Sowuu, external programs). It does not run
notifiers, actions, or scripts — put anything that sends or changes things outside Sowuu
there, not in a source or processor. Run `sowuu dev pause` first to check types and skill
without running sources or processors (until `sowuu dev resume`).
Sowuu generates `.sowuu/` with the full guide, examples and types.
