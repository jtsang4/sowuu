# Saved copies

Keeps readable copies of pages that the person names, with every text that was seen of them.

## Files of a copy

```text
personal/kept/<id>/
  index.md                                   # the newest text
  comments.md                                # its comments, if it has some
  original/
    checks.txt                               # a line for each check that counts: its time and the text it found
    v/
      20270101T090000123Z-a1b2c3d4.md          # a text, named by when it was first seen (UTC) and its hash
      20270101T090000123Z-a1b2c3d4.comments.md
      20270103T081500456Z-0b1c2d3e.handed.md   # handed in at that time, nobody said from which day it is
      20261204-5e6f7a8b.handed-for.md          # handed in as the text of that day
```

There is no list of versions besides the files. `src/versions.ts` reads them, in the app too. In the frontmatter, `url` is
the address, `checking` is `Off` if the person stopped the checks, and `details` has what the page shows: the last check that
could read it (`checked`), how the newest text came (`origin`), and why the last check failed (`trouble`).

## Numbers

- A page is checked every 4 hours. If nobody named it for 14 days, once a day, and after 30 days no more until somebody names
  it again in any resource. With `--watch`, it is checked every 4 hours until the person stops that.
- `checks.txt` gets one line for each day, and one for each new text.
- At most 60 texts stay. The first, the newest 30 and all that were handed in are among them. Of the others, those go first
  that are closest to their neighbours in time. Their lines in `checks.txt` stay, so `at.ts` can say that a text is missing.
- A page can have 8 MB, its text 1,000,000 characters, and an answer 30 seconds.

## How it works

Scripts only write into `kept.db` on this device that a page is due, or a text that was handed in. The collector does the
rest: `changes` names the copies that have something to do, and `fetch` reads the page, writes what it found into `kept.db`,
and puts the copy together from that and what Sowuu has. So a crash, a check at the same time, or another device that
replaced the copy loses nothing: what is missing is added at the next run.

An answer that failed, is empty, or looks like a login, an error or much less than before is never stored. The copy
then says why it is not up to date. The person can take such a text with `--accept`.

Each device checks the pages that were kept on it. It has one subscription for public pages and one for each
program, so a login that is missing marks only the pages that need it. Which programs it may run, the rules that agents wrote, and the
addresses it checks are only in the directory of the extension on that device, so nothing that syncs can start a program.

On Windows, npm installs its programs as `.cmd` files, which only the shell can start. `src/program.ts` passes the arguments
in variables, so nothing in an address becomes a command. Only a quotation mark or a line break in an argument of a rule
cannot be passed that way, and the copy then says so.

The built-in rules for Feishu/Lark (`lark-cli`), GitHub (`gh`) and GitLab (`glab`) were written from their public
documentation and source and have not been run against real accounts. If a program's real answer has another shape,
Sowuu keeps the last good copy (or saves nothing) and reports why; an agent can check what the program prints and
override the rule with `rules.ts`. Rules for Feishu minutes and chats are missing, because the shape of their answers
could not be established.
