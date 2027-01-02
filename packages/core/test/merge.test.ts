import { expect, test, vi } from "vite-plus/test";
import { parse, update } from "../src/document.ts";
import { fileMoves, mergeDocument, mergeText } from "../src/merge.ts";
import { random } from "./helpers.ts";

test("a move pairs unique vanished and new files, even when only the changed paths are known", () => {
  const file = (path: string, hash: string) => ({ path, hash, size: hash.length });
  const gone = [
    file("Draft/17 Gate.md", "gate"),
    file("Mill", "mill"),
    file("old/index.md", "page"),
  ];
  const added = [
    file("Final/17 Gate.md", "gate"),
    file("mill", "mill"),
    file("new/index.md", "page"),
  ];
  const stayed = file("copy", "gate");
  const expected = new Map(gone.map((f, i) => [f.path, added[i]!.path]));
  expect(fileMoves(gone, added)).toEqual(expected);
  expect(fileMoves([...gone, stayed], [...added, stayed])).toEqual(expected);
});

test("a copy, a replacement, empty files and ambiguous pairs do not establish a move", () => {
  const entries = (files: Record<string, string>) =>
    Object.entries(files).map(([path, hash]) => ({ path, hash, size: hash.length }));
  const before = entries({
    a: "same",
    b: "same",
    c: "two",
    blank: "",
    "index.md": "home",
    original: "copy",
    edited: "old",
    replace: "taken",
    gone: "new",
  });
  const after = entries({
    d: "same",
    e: "two",
    f: "two",
    empty: "",
    page: "home",
    original: "copy",
    duplicate: "copy",
    edited: "changed",
    elsewhere: "old",
    replace: "new",
  });
  expect(fileMoves(before, after)).toEqual(new Map());
  expect(fileMoves(after, before)).toEqual(new Map());
});

const base =
  "---\ntitle: Fix login # keep me\nstatus: open\ntags: [a, b]\n---\none\ntwo\nthree\nfour\n";

test("fields merge separately and the last writer wins only on the same field", () => {
  const ours = base
    .replace("status: open", "status: done\nassignee: me")
    .replace("[a, b]", "[b, c]");
  const theirs = base.replace("status: open", "status: doing").replace("[a, b]", "[a, b, d]");
  const merged = mergeDocument(base, ours, theirs)!;
  expect(merged).toContain("# keep me");
  expect(merged).toMatch(/status: done/);
  expect(merged).toMatch(/assignee: me/);
  expect(merged).toContain("tags: [ b, d, c ]");
});

test("separate body changes merge and overlapping ones do not", () => {
  expect(mergeText("one\ntwo\nthree\n", "ONE\ntwo\nthree\n", "one\ntwo\nTHREE\n")).toBe(
    "ONE\ntwo\nTHREE\n",
  );
  expect(mergeText("one\ntwo\n", "ONE\ntwo\n", "Uno\ntwo\n")).toBeNull();
});

test("a log with very many lines merges", () => {
  const log = Array.from({ length: 300_000 }, (_, i) => `${i}\n`).join("");
  expect(mergeText(log, log + "ours\n", "theirs\n" + log)).toBe(`theirs\n${log}ours\n`);
});

test("both additions fit at one gap, in server order, without changing other lines", () => {
  expect(mergeText("one\n", "one\nsecond\n", "one\nfirst\n")).toBe("one\nfirst\nsecond\n");
  expect(mergeText("one\r\nend", "one\r\nx\r\nx\r\nend", "one\r\ny\r\nend")).toBe(
    "one\r\ny\r\nx\r\nx\r\nend",
  );
  expect(mergeText("one\ntwo\n", "a\none\nx\ntwo\n", "b\none\nx\ntwo\nc\n")).toBe(
    "b\na\none\nx\ntwo\nc\n",
  );
  expect(mergeDocument(base, base + "second\n", base.replace("open", "done") + "first\n")).toBe(
    base.replace("open", "done") + "first\nsecond\n",
  );
});

test("a shared empty page can have a common opening and two new blocks", () => {
  expect(mergeText("", "# Log\n\nB\n", "# Log\n\nA\n")).toBe("# Log\n\nA\n\nB\n");
  expect(mergeText("", "A\n", "B\n")).toBe("B\nA\n");
});

test("blank lines between paragraphs are no shared text", () => {
  const log = "# Log\n\nMonday\n";
  expect(mergeText(log, log + "\nI called Anna.\n", log + "\nThe boiler is fixed.\n")).toBe(
    log + "\nThe boiler is fixed.\n\nI called Anna.\n",
  );
  expect(mergeText("", "# Day\n\nAnna\n\nBen\n", "# Day\n\nboiler\n\npump\n")).toBe(
    "# Day\n\nboiler\n\npump\n\nAnna\n\nBen\n",
  );
  expect(mergeText("", "# Day\n\n- Anna\n", "# Day\n\n- boiler\n")).toBe(
    "# Day\n\n- boiler\n- Anna\n",
  );
  const two = "one\n\ntwo\n";
  expect(mergeText(two, "one\n\nA\n\ntwo\n", "one\n\nB\n\ntwo\n")).toBe("one\n\nB\n\nA\n\ntwo\n");
  const heard = vi.fn();
  expect(mergeText(log, log + "\n", log + "\nTuesday\n", heard)).toBe(log + "\nTuesday\n");
  expect(heard).not.toHaveBeenCalled();
  expect(mergeText(log, log + "\nsame\nA\n", log + "\nsame\nB\n")).toBeNull();
});

test("an old blank line cannot split an added passage or repeat a shared task", () => {
  const before = "start\n\nend\n";
  expect(mergeText(before, "start\naa\n\nbb\n\nend\n", "start\ncc\n\ndd\n\nend\n")).toBe(
    "start\ncc\n\ndd\n\naa\n\nbb\n\nend\n",
  );
  for (const [mine, other] of [
    ["# Log\n\nx\n", "# Log\n\n\nx\n"],
    ["# Log\n- x\n\n", "# Log\n\n- x\n"],
    ["# Log\nfirst\n\nsecond\n", "# Log\nsecond\n\nthird\n"],
  ] as const) {
    expect(mergeText("# Log\n\n", mine, other)).toBeNull();
    expect(mergeText("# Log\n\n", other, mine)).toBeNull();
  }
  expect(mergeText("# Log\n", "# Log\n\nfoo\n", "# Log\n\n\n")).toBeNull();
});

test("an addition keeps its heading, list parent and side of a fence or header", () => {
  for (const [before, mine, other] of [
    ["", "# A\n- apples\n", "# A\n~~~js\nopen()\n"],
    ["# A\n- x\n", "# A\n- x\n  - nested\n", "# A\n- x\n- y\n"],
    ["- x\n", "- x\ncontinued\n", "- x\nmore\n- y\n"],
    ["# A\nx\n", "# A\nx\n- apples\n", "```\nx\n"],
    ["# A\nx\ny\n", "# A\nx\n- apples\ny\n", "# A\n~~~\nx\ny\n~~~\n"],
    ["first\nlast\n", "first\n- apples\nlast\n", "Section\n===\nfirst\nlast\n"],
    ["# A\n", "# A\nx\n", "# A\ny\n---\n"],
    ["# A\nx\ny\n", "# A\nx\ny\nz\n", "# A\n### B\nx!\ny\n"],
    // Another name for the first heading does not explain the second one.
    ["# A\nx\ny\n", "# A\nx\ny\nz\n", "# B\nx\n# C\ny\n"],
    ["# A\nx\n\ny\n", "# A\nx\nz\ny\n", "# A\n## B\nx\n\ny\n"],
    ["x: 1\ny: 2\n", "x: 1\nitem: apple\ny: 2\n", "---\nx: 1\ny: 2\n---\n"],
  ] as const) {
    expect(mergeText(before, mine, other), other).toBeNull();
    expect(mergeText(before, other, mine), mine).toBeNull();
  }
  // What is on the server comes first. So only a heading from there can get between.
  for (const [before, mine, other] of [
    ["# A\n", "# A\napples\n", "# A\n## B\nberries\n"],
    ["> - x\n", "> - x\n> - apples\n", "> - x\n> ## B\n> - berries\n"],
  ] as const) {
    expect(mergeText(before, mine, other), other).toBeNull();
    expect(mergeText(before, other, mine), mine).toBe(mine + other.slice(before.length));
  }
  expect(mergeText("# A\nx\n", "# A\n- apples\nx\n", "# A\nx\n## B\n")).toBe(
    "# A\n- apples\nx\n## B\n",
  );
});

test("a replacement cannot give another person credit for a payment or turn instructions into an example", () => {
  const list = "## Ada\n- Keys returned\n- Unit 2\n- Deposit due\n";
  const table = "## Ada\r\n\r\n| Item | Status |\r\n|---|---|\r\n| Rent | Due |\r\n";
  const steps = "Before leaving\nClose the windows\nLock the door\nTurn off the lights\n";
  for (const [before, mine, other] of [
    [list, list.replace("due", "paid"), list.replace("- Unit", "## Ben\n- Unit")],
    [table, table.replace("Due", "Paid"), table.replace("| Item", "## Ben\r\n\r\n| Item")],
    [steps, steps.replace("door", "gate"), "~~~text\n" + steps + "~~~\n"],
    [steps, steps.replace("door", "gate"), "## Optional\n" + steps],
  ] as const) {
    expect(mergeText(before, mine, other), other).toBeNull();
    expect(mergeText(before, other, mine), mine).toBeNull();
  }
});

test("moving a heading or a block boundary can also put an edit in the wrong place", () => {
  const page = "## Ada\n- Keys\n- Unit 2\n- Deposit due\n- Call\n\n## Ben\n- Unit 3\n";
  const moved = page.replace("## Ben\n", "").replace("- Unit 2", "## Ben\n- Unit 2");
  expect(mergeText(page, page.replace("- Call", "- Paid\n- Call"), moved)).toBeNull();
  const sample = "~~~\nhelp\n~~~\nTest manually\n- mail\n- call\n";
  const longer = sample.replace("~~~\nTest", "Test") + "~~~\n";
  expect(mergeText(sample, sample.replace("- mail", "- stop\n- mail"), longer)).toBeNull();
  expect(mergeText(longer, sample, longer.replace("mail", "print"))).toBeNull();
  const card = "---\nname: Test\nowner: Ada\nfee: unpaid\nunit: 2\n---\n";
  const shorter = card.replace("2\n---\n", "2\n").replace("Test\n", "Test\n---\n");
  expect(mergeText(card, shorter, card.replace("unpaid", "paid"))).toBeNull();
});

test("an indented entry cannot change owners when another person joins the list", () => {
  const list = "- Ada\n  - April\n  - Deposit due\n";
  const other = list.replace("- Ada\n", "- Ada\n- Ben\n");
  expect(mergeText(list, list + "  - May paid\n", other)).toBeNull();
  expect(mergeText(list, other, list.replace("due", "paid"))).toBeNull();
  expect(mergeText(list, list + "  - May paid\n", list.replace("Ada", "Ada Brown"))).toBe(
    "- Ada Brown\n  - April\n  - Deposit due\n  - May paid\n",
  );
});

test("sections that two devices begin follow each other, and a task can follow a sentence", () => {
  const day = "# Monday\n\n";
  const [ran, read] = ["## Morning\n\nRan.\n", "## Evening\n\nRead.\n"];
  expect(mergeText(day, day + ran, day + read)).toBe(`${day}${read}\n${ran}`);
  expect(mergeText(day, day + "- call Ada\n", day + "Slept well.\n")).toBe(
    day + "Slept well.\n\n- call Ada\n",
  );
  const woke = day + "Woke.\n";
  expect(mergeText(woke, `${woke}\n${ran}`, `${woke}\n${read}`)).toBe(`${woke}\n${read}\n${ran}`);
});

test("edits of different lines merge, also when one of them changes the headings", () => {
  const plan =
    "# Plan\n\nRoof 100.\n\n## People\n\nAda calls.\nBo writes.\n\n## Later\n\nNothing.\n";
  const call = (text: string) => text.replace("Ada calls", "Ada visits");
  for (const [from, to] of [
    ["# Plan", "# The plan"],
    ["## People", "## Who helps"],
    ["## Later\n\nNothing.\n", ""],
    ["Nothing.\n", "Paint.\n\n## Risks\n\nRain.\n"],
    ["## Later", "## Dates\n\nMay.\n\n## Later"],
    ["Roof 100.", "Roof 150.\n\n```sh\n# no heading\n```"],
  ] as const) {
    const mine = plan.replace(from, to);
    expect(mergeText(plan, mine, call(plan)), to).toBe(call(mine));
    expect(mergeText(plan, call(plan), mine), to).toBe(call(mine));
  }
  // A new line stays under a heading that another device renames.
  const added = plan.replace("Bo writes.\n", "Bo writes.\nCy cooks.\n");
  expect(mergeText(plan, added, plan.replace("## People", "## Who helps"))).toBe(
    added.replace("## People", "## Who helps"),
  );
  const code = plan.replace("Roof 100.", "```sh\n# no heading\n```");
  expect(mergeText(plan, added, code)).toBe(added.replace("Roof 100.", "```sh\n# no heading\n```"));
  // A line that is there twice does not stand in the way of an edit elsewhere.
  const twice = "a\n\nb\n\n```\nx\n```\n";
  expect(mergeText(twice, twice + "\n```\ny\n```\n", "a\nnew\n\nb\n\n```\nx\n```\n")).toBe(
    "a\nnew\n\nb\n\n```\nx\n```\n\n```\ny\n```\n",
  );
});

test("a header without a final newline stays separate from a new body", () => {
  const header = "---\ntitle: Log\n---";
  expect(mergeDocument("", header, "body\n")).toBe(header + "\nbody\n");
  expect(mergeDocument("", "body\n", header)).toBe(header + "\nbody\n");
});

test("an overlapping edit is not proof of two complete additions", () => {
  for (const [before, mine, other] of [
    ["12", "123\n", "124\n"],
    ["x\n", "x\nleft", "x\nright"],
    ["x\n", "x\nx\n", "x\ny\n"],
    ["x\n", "x\ny\nz\n", "x\nz\n"],
    ["x\n", "X\nnew\n", "Y\nnew\n"],
    ["x\ny\n", "x\na\n", "x\nb\n"],
  ] as const) {
    expect(mergeText(before, mine, other)).toBeNull();
    expect(mergeText(before, other, mine)).toBeNull();
  }
});

test("whoever combined two additions hears of it, since the text can contradict itself", () => {
  const heard = vi.fn();
  expect(mergeText("# Anna\n", "# Anna\nPhone: 1\n", "# Anna\nPhone: 2\n", heard)).toBe(
    "# Anna\nPhone: 2\nPhone: 1\n",
  );
  expect(heard).toHaveBeenCalledOnce();
  heard.mockClear();
  mergeText("1\n2\n", "1\nsame\n2\n", "1\nsame\n2\n3\n", heard);
  mergeText("1\n2\n3\n", "0\n1\n2\n3\n", "1\n2\n3\n4\n", heard);
  expect(heard).not.toHaveBeenCalled();
});

test("different additions to the header of any file are not put one after the other", () => {
  const card = "---\ntitle: Boiler\n---\ntext\n";
  const add = (line: string) => card.replace("Boiler\n", `Boiler\n${line}\n`);
  expect(mergeText(card, add("status: open"), add("status: done"))).toBeNull();
  expect(
    mergeText(card, add("status: open"), card.replace("title:", "status: done\ntitle:")),
  ).toBeNull();
  expect(mergeText("text\n", "first\ntext\n", "---\na: 1\n---\ntext\n")).toBeNull();
  expect(mergeText(card, card + "ours\n", card + "theirs\n")).toBe(card + "theirs\nours\n");
  // An edit of the body sends the whole file through the ordinary three-way merge.
  const page = "---\ntitle: Boiler\nassignee: Ada\n---\n\n# Work\n\n- Wait\n- Check\n";
  const mine = page.replace("title:", "status: open\ntitle:").replace("Wait", "Leave");
  const other = page.replace("Ada", "Ada\nstatus: done");
  expect(mergeText(page, mine, other)).toBeNull();
  expect(mergeText(page, mine, page + "- Lock up\n")).toBe(mine + "- Lock up\n");
});

test("a custom header still leaves the body of index.md under its own headings", () => {
  const page = "---\nproject = 'Oak'\n---\n## Ada\n- Unit 2\n";
  const mine = page + "- Paid\n";
  expect(mergeDocument(page, mine, page.replace("- Unit", "## Ben\n- Unit"))).toBeNull();
  expect(mergeDocument(page, mine, page.replace("Ada", "Ada Brown"))).toBe(
    mine.replace("Ada", "Ada Brown"),
  );
});

/** Lines of a small vocabulary repeat, as blank lines, fences and brackets do. */
test("no combination of edits drops, invents or reorders a line", () => {
  const { chance, pick } = random(1);
  const words = ["", "", "a", "b", "```", "|---|", "1. x", "}"];
  const edited = (base: string[]) => {
    const lines = [...base];
    for (let n = pick([1, 2, 3]); n > 0; n--) {
      const at = pick([...lines.keys(), lines.length]);
      if (chance(0.3)) lines.splice(at, 1);
      else lines.splice(at, 0, chance(0.5) ? pick(words) : `n${pick([...Array(30).keys()])}`);
    }
    return lines;
  };
  const filled = (text: string) => text.split(/\r?\n/).filter(Boolean);
  const isWithin = (some: string[], all: string[]) => {
    let at = 0;
    for (const line of all) if (line === some[at]) at++;
    return at === some.length;
  };
  let merged = 0;
  for (let run = 0; run < 20_000; run++) {
    const end = pick(["\n", "\r\n"]);
    const base = Array.from({ length: pick([0, 1, 3, 6]) }, () => pick(words));
    const texts = [base, edited(base), edited(base)].map(
      (lines) => lines.join(end) + (chance(0.8) && lines.length ? end : ""),
    );
    const result = mergeText(texts[0]!, texts[1]!, texts[2]!);
    if (result === null) continue;
    merged++;
    const [before, ours, theirs, after] = [...texts, result].map(filled) as string[][];
    const count = (lines: string[], line: string) => lines.filter((l) => l === line).length;
    for (const line of new Set([...ours!, ...theirs!])) {
      const [was, mine, other] = [before!, ours!, theirs!].map((l) => count(l, line));
      const isAdded = (mine! > was! && other! >= was!) || (other! > was! && mine! >= was!);
      if (isAdded) expect(after, JSON.stringify(texts)).toContain(line);
    }
    expect([...ours!, ...theirs!]).toEqual(expect.arrayContaining(after!));
    if (isWithin(before!, ours!) && isWithin(before!, theirs!)) {
      expect(isWithin(before!, after!), JSON.stringify(texts)).toBe(true);
    }
  }
  expect(merged).toBeGreaterThan(5000);
});

test("updating fields keeps the rest of the file", () => {
  // The code of an extension can leave a field undefined, and does not mean to remove it.
  const absent = { title: undefined } as object;
  expect(update(base, { status: "done", tags: null, ...absent })).toBe(
    "---\ntitle: Fix login # keep me\nstatus: done\n---\none\ntwo\nthree\nfour\n",
  );
});

test("two updates of an extension do not mix", () => {
  const row = (version: string, commit: string, enabled = true) =>
    `---\nenabled: ${enabled}\ninstalled:\n  spec: git:https://example.com/x.git\n  version: ${version}\n  commit: ${commit}\n---\n`;
  const merged = mergeDocument(row("1", "a"), row("2", "b"), row("1", "c", false));
  expect(merged).toBe(row("2", "b", false));
});

test("a merge keeps comments, and values as they are written", () => {
  const before = "---\nstatus: open\n---\ntext\n";
  const theirs = before.replace("open", "doing");
  const extra = "version: 1.10\nphone: 0123456789\norder: 12345678901234567890";
  const ours = before.replace("open", `open\n# Ask before closing this\n${extra}`);
  const merged = mergeDocument(before, ours, theirs)!;
  expect(merged).toContain("status: doing");
  expect(merged).toContain("# Ask before closing this");
  for (const line of extra.split("\n")) expect(merged).toContain(line);
  expect(update(ours, { phone: "0123" })).toContain('phone: "0123"');
});

test("frontmatter with references cannot break a merge or a scan", () => {
  const before = "---\na: 1\nb: 2\n---\none\n\ntwo\n";
  const ours = before.replace("a: 1", "z: &x [1]\na: *x");
  const theirs = before.replace("b: 2", "b: 3").replace("two", "2");
  const merged = mergeDocument(before, ours, theirs);
  expect(merged === null || merged.includes("*x")).toBe(true);
  const levels = Array.from(
    { length: 12 },
    (_, i) => `l${i + 1}: &l${i + 1} [*l${i}, *l${i}, *l${i}]`,
  );
  const endless = `---\nl0: &l0 [x, x, x]\n${levels.join("\n")}\n---\ntext\n`;
  expect(parse(endless).body).toContain("text");
});

test("only a line of its own ends the frontmatter", () => {
  const text = "---\ntitle: Plan ---\nnote: |\n  one\n  ---\n  two\nstatus: open\n---\nbody\n---\n";
  expect(update(text, { status: "done" })).toBe(text.replace("open", "done"));
  expect(parse("---\n---\nbody\n---\n")).toEqual({ meta: {}, body: "body\n---\n" });
});

test("a list in another order stays so when another field changes elsewhere", () => {
  const text = (steps: string, status: string) =>
    `---\nsteps: [${steps}]\nstatus: ${status}\n---\nx\n`;
  const merged = mergeDocument(text("a, b", "open"), text("b, a", "open"), text("a, b", "done"));
  expect(merged).toBe(text("b, a", "done").replace("[b, a]", "[ b, a ]"));
});
