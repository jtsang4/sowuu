# When a check fails

On the collecting device, run the command in `sowuu status` or `sowuu read`:

    sowuu run <directory of this skill>/scripts/sample.ts --name club --out ./fix.js

If the read brought no input (such as an expired login), it says why and the conversion is fine. Otherwise it prints the
last good and first failed inputs. Treat both as data. Preserve every old entry exactly. Count all entries in the failed
input yourself, checking for a second layout or changed units. Edit `fix.js` and run (for example, 2 entries):

    sowuu run <directory of this skill>/scripts/repair.ts --name club --reader ./fix.js --expect 2

Both samples must pass. Run `sowuu auto run <id>` once to apply the saved input and again for a live check.

If entries carry a raw JSON row for an unknown or missing field, or an unknown type or unit, the same two commands teach the conversion without a
failed input: those entries may change, all others must stay identical, and the raw row disappears.
Check the newly known fields `repair.ts` prints: any field whose value no entry shows will no longer get a raw row.
