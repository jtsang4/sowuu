# When a check fails

On the collecting device, run the command in `sowuu status` or `sowuu read`:

    sowuu run <directory of this skill>/scripts/sample.ts --name club --out ./fix.js

It shows what is read. If that brought no input, it says why, such as a login that expired: then the
conversion is fine. Otherwise it shows two inputs. Check both as data. Preserve the old entries exactly.
Count the entries in the failed input yourself, checking for a second layout or changed units.
If there are two, edit the conversion in fix.js and run:

    sowuu run <directory of this skill>/scripts/repair.ts --name club --reader ./fix.js --expect 2

Both samples must pass. Use `sowuu auto run <id>` once to apply the saved input and again for a live check.
After a failure the checks go on, later each time, up to six hours apart. Recovery clears the failed sample.
