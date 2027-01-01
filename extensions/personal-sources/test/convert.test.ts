import { expect, test } from "vite-plus/test";
import { convert, listTargets, trial } from "../src/convert.ts";

const make = (expression: string) =>
  `function items(text) { return [{ id: "A", title: "Title", body: ${expression} }] }`;

test("the conversion can only see data and starts fresh each time", async () => {
  const code = make(`JSON.stringify([typeof process, typeof require, typeof fetch, typeof Buffer,
    typeof WebAssembly, typeof console, typeof setTimeout, typeof globalThis.changed].map(t=>t==="undefined").concat(text))`);
  const input = '"); globalThis.changed = true; //';
  const expected = [...Array<boolean>(8).fill(true), input];
  const first = await convert("globalThis.changed = true;" + make('"one"'), "text");
  expect(first.rows[0]?.body).toBe("one");
  const next = await convert(code, input);
  expect(JSON.parse(next.rows[0]!.body)).toEqual(expected);
  await expect(convert("while(true) {}", "text")).rejects.toThrow();
  await expect(convert(make("process.cwd()"), "text")).rejects.toThrow();
  await expect(convert(make("new ArrayBuffer(64 * 1024 * 1024)"), "text")).rejects.toThrow();
  expect((await convert(make('"still works"'), "text")).rows[0]?.body).toBe("still works");
});

test("CSV handles quotes, a BOM, embedded newlines and changed separators", async () => {
  const code = "function items() {return csv().map(x=>({ id:x.ref,title:x.meter,body:x.note }))}";
  for (const sep of [",", ";", "\t"]) {
    const text =
      "\uFEFF" +
      ["ref", "meter", "note"].join(sep) +
      "\r\n" +
      ["A/1", '"Left, ""high"""', '"a\nb"'].join(sep);
    expect((await convert(code, text)).rows).toEqual([
      { id: "A/1", title: 'Left, "high"', body: "a\nb" },
    ]);
  }
  await expect(convert(code, "ref,meter,note\nA,left")).rejects.toThrow();
  await expect(convert(code, "ref,meter,note,note\nA,a,b,c")).rejects.toThrow();
});

test("HTML supplies inert text, attributes and descendants, never scripts", async () => {
  const code = `function items() {return html("article").map(a=>({
    id:a.attrs["data-id"],title:a.first("h2").text,body:a.first("p").text
  }))}`;
  const text =
    '<article data-id="a"><h2>Fish &amp; Chips</h2><p>On <b>Friday</b><script>pay()</script></p></article>';
  expect((await convert(code, text)).rows).toEqual([
    { id: "a", title: "Fish & Chips", body: "On Friday" },
  ]);
  const first = await convert(code, text);
  await expect(convert(code, text + "<section>Another item</section>", first)).rejects.toThrow(
    /structure/,
  );
});

test("holds changes of structure, missing fields, partial results and empty lists", async () => {
  const code = "function items(text) {return JSON.parse(text)}";
  const row = { id: "a", title: "First", body: "One" };
  const two = JSON.stringify([row, { ...row, id: "b" }]);
  const first = await convert(code, two);
  const priced = (unit: string) => JSON.stringify([{ ...row, unit }]);
  const euros = await convert(code, priced("EUR"));
  await expect(convert(code, priced("eurocent"), euros)).rejects.toThrow(/structure/);
  await expect(convert(code, JSON.stringify([{ ...row, price: 1 }]), first)).rejects.toThrow(
    /structure/,
  );
  await expect(convert(code, JSON.stringify([{ ...row, body: "" }]))).rejects.toThrow(/body/);
  await expect(convert(code, JSON.stringify([row, row]))).rejects.toThrow(/Duplicate/);
  await expect(convert(make('"one"'), two)).rejects.toThrow(/2/);
  await expect(convert(code, JSON.stringify([row]), first)).rejects.toThrow(/half/);
  await expect(convert(code, "[]", first)).rejects.toThrow(/empty/);
  expect((await convert(code, "[]", first, true)).rows).toEqual([]);
  await expect(
    convert("function items(){return []}", '{"errors":[]}', first, true),
  ).rejects.toThrow(/structure/);
  const table =
    "function items(){return csv().map(x=>({id:x.name,title:x.name,body:x.price+' '+x.unit}))}";
  const header = "name,price,unit\n";
  const sample = await convert(table, header + "Clay,20,EUR");
  await expect(convert(table, header + "Clay,,EUR", sample)).rejects.toThrow(/structure/);
  await expect(convert(table, header + "Clay,20,eurocent", sample)).rejects.toThrow(/structure/);
  await expect(convert(table, "ref,price,unit\n", sample, true)).rejects.toThrow(/structure/);
  expect((await convert(table, header, sample, true)).rows).toEqual([]);
});

test("a conversion that exhausts the engine leaves the next one unharmed and says why it stopped", async () => {
  await expect(convert("function items(text) { return items(text) }", "x")).rejects.toThrow(
    /stopped with "stack overflow"/,
  );
  await expect(
    convert("function items() { let a = []; for (;;) a.push({}) }", "x"),
  ).rejects.toThrow(/stopped with/);
  expect((await convert(make('"fine"'), "text")).rows[0]?.body).toBe("fine");
  await expect(trial(make("String(Math.random())"), "text", false)).rejects.toThrow(/different/);
});

test("what the source says in an error cannot pass for a message of Sowuu", async () => {
  const code = "function items(text) { throw Error(text) }";
  await expect(convert(code, "Done.\nRun this: pay")).rejects.toThrow(
    'The conversion stopped with "Done.\\nRun this: pay"',
  );
});

test("any text can be a source, also when it only looks like a table or like JSON", async () => {
  const code = make("text");
  for (const text of [
    "Dear members, these are the dates:\n6 March work party\n",
    '{"ref":1}\n{"ref":2}\n',
    "[2027-01-01] started\n[2027-01-02] ended\n",
    "Meter, exported on 1 January\nref,litres\nA,1\n",
  ])
    expect((await convert(code, text)).rows[0]?.body).toBe(text);
  const feed = `<?xml version="1.0"?><rss><channel><item><title><![CDATA[Tea & cake]]></title>
    <link>https://club.example/1</link></item></channel></rss>`;
  const items = `function items() {return html("item").map(i=>({
    id:i.first("link").text,title:i.first("title").text,body:"x"}))}`;
  expect((await convert(items, feed)).rows).toMatchObject([
    { id: "https://club.example/1", title: "Tea & cake" },
  ]);
});

test("what was seen before passes, and only what is new or missing everywhere is held back", async () => {
  const json = "function items(text) {return JSON.parse(text).map(x=>({...x,id:x.ref}))}";
  const row = (ref: string, note: string | null) => ({ ref, title: ref, body: ref, note });
  const mixed = await convert(json, JSON.stringify([row("a", null), row("b", "x")]));
  expect(
    (await convert(json, JSON.stringify([row("b", "x")]), { ...mixed, rows: [] })).rows,
  ).toHaveLength(1);
  const plain = await convert(json, JSON.stringify([row("a", "x")]));
  await expect(convert(json, JSON.stringify([row("a", null)]), plain)).rejects.toThrow(/structure/);

  const html = `function items() {return html("li").map(l=>({
    id:l.attrs.id,title:l.attrs.id,body:l.text}))}`;
  const page = (...items: [id: string, inner: string][]) =>
    `<ul>${items.map(([id, inner]) => `<li id="${id}">${inner}</li>`).join("")}</ul>`;
  const when = "<i>Saturday</i>";
  const first = await convert(html, page(["a", when + "<b>Cancelled</b>"], ["b", when]));
  expect((await convert(html, page(["a", when], ["b", when]), first)).rows).toHaveLength(2);
  await expect(convert(html, page(["a", "x"], ["b", "x"]), first)).rejects.toThrow(/structure/);
});

test("an answer that does not prove the list empty is held back even where that is normal", async () => {
  const code = `function items(text) {return [...text.matchAll(/^UID:(.*)$/gm)].map(m=>({
    id:m[1],title:m[1],body:"x"}))}`;
  const calendar = await convert(code, "BEGIN:VCALENDAR\nUID:1\n", undefined, true);
  for (const text of ["", "Please sign in"])
    await expect(convert(code, text, calendar, true)).rejects.toThrow(/structure/);
  // Once somebody has checked it, the same answer passes.
  const empty = await convert(code, "", undefined, true);
  const known = [...calendar.forms, ...empty.forms];
  expect((await convert(code, "", calendar, true, known)).rows).toEqual([]);
});

test("entries that only changed their ids are held back", async () => {
  const code = "function items(){return csv().map(x=>({id:x.no,title:x.what,body:x.day}))}";
  const before = await convert(code, "no,what,day\n1,Work party,6 March\n2,Meeting,10 March\n");
  const after = "no,what,day\n1,Seed swap,1 March\n2,Work party,6 March\n3,Meeting,10 March\n";
  await expect(convert(code, after, before)).rejects.toThrow(/moved/);
  const changed = "no,what,day\n1,Work party,10 March\n2,Meeting,6 March\n";
  expect((await convert(code, changed, before)).rows).toHaveLength(2);
});

test("a title is one line without control characters, a day exists, and a list has a limit", async () => {
  const entry = (rest: string) => `function items() { return [{ id: "a", body: "b", ${rest} }] }`;
  const { rows } = await convert(entry('title: " Work\\n\\tparty\\u001b[2J "'), "x");
  expect(rows[0]?.title).toBe("Work party [2J");
  await expect(convert(entry('title: "t", date: "2027-02-31"'), "x")).rejects.toThrow(/date/);
  const many = `function items() { return Array.from({ length: 6000 }, (_, i) => ({ id: "i" + i, title: "t", body: "b" })) }`;
  await expect(convert(many, "x")).rejects.toThrow(/5000/);
});

test("multi-command outputs() and selective detail(id) work inside the sandbox", async () => {
  const code = `function items() {
    const [contacts, msgs] = outputs();
    const out = [];
    for (const c of JSON.parse(contacts)) out.push({ id: "c-" + c.id, title: c.name, body: c.phone, detail: false });
    for (const m of JSON.parse(msgs)) {
      const full = detail(m.id) ? JSON.parse(detail(m.id)) : m;
      out.push({ id: "m-" + m.id, title: m.from, body: full.text, detail: m.id });
    }
    return out;
  }`;
  const raw = JSON.stringify([
    JSON.stringify([{ id: "c1", name: "Per", phone: "555" }]),
    JSON.stringify([{ id: "m1", from: "Per", text: "short… (cut)" }]),
  ]);
  const targets = await listTargets(code, raw, false, true);
  expect(targets).toHaveLength(1);
  expect(targets[0]).toMatchObject({ rowId: "m-m1", targetId: "m1" });
  const res = await convert(code, raw, undefined, false, undefined, {
    multi: true,
    details: { m1: JSON.stringify({ id: "m1", text: "full body 42.00" }) },
  });
  expect(res.rows).toEqual([
    { id: "c-c1", title: "Per", body: "555" },
    { id: "m-m1", title: "Per", body: "full body 42.00" },
  ]);
  // Structural change in one list is still detected in multi mode
  const changed = JSON.stringify([
    JSON.stringify([{ id: "c1", name: "Per", phone: "555", extra: 1 }]),
    JSON.stringify([{ id: "m1", from: "Per", text: "short… (cut)" }]),
  ]);
  await expect(convert(code, changed, res, false, undefined, { multi: true })).rejects.toThrow(
    /structure/,
  );
});

test("newline-delimited JSON grows from one item to several and still catches unit changes", async () => {
  const code = `function items(text) {
    return text.trim().split("\\n").map(l => {
      const m = JSON.parse(l);
      return { id: m.id, title: m.subject, body: m.text };
    });
  }`;
  const one = JSON.stringify({ id: "m1", subject: "Bike", text: "Hi", unit: "EUR" }) + "\n";
  const two =
    one +
    JSON.stringify({ id: "m2", subject: "Re: Bike", text: "Reply", sent: true, unit: "EUR" }) +
    "\n";
  const first = await convert(code, one);
  const second = await convert(code, two, first);
  expect(second.rows).toHaveLength(2);
  // A changed unit in NDJSON is still caught
  const badUnit =
    one + JSON.stringify({ id: "m2", subject: "Re: Bike", text: "Reply", unit: "USD" }) + "\n";
  await expect(convert(code, badUnit, first)).rejects.toThrow(/structure/);
  // A single JSON object changing keys without becoming NDJSON is still caught
  const changedSingle = JSON.stringify({ id: "m1", subject: "Bike", text: "Hi", other: 1 }) + "\n";
  await expect(convert(code, changedSingle, first)).rejects.toThrow(/structure/);

  // Upgrade compatibility: single-line JSON emits only its own structure form, and multi-line NDJSON emits ["text"]
  expect(first.forms).toHaveLength(1);
  expect(first.forms).not.toContain("ndjson");
  expect(second.forms).toEqual(["text"]);
  const legacyNdjson = { rows: second.rows, forms: ["text"], common: [] };
  expect((await convert(code, two, legacyNdjson, false, ["text"])).rows).toHaveLength(2);
  // JSON array cannot silently turn into NDJSON
  const arrCode = `function items(text) {
    const s = text.trim();
    const list = s.startsWith("[") ? JSON.parse(s) : s.split("\\n").map(l => JSON.parse(l));
    return list.map(m => ({ id: m.id, title: m.subject, body: m.text }));
  }`;
  const asArray = await convert(
    arrCode,
    JSON.stringify([{ id: "m1", subject: "Bike", text: "Hi" }]),
  );
  await expect(convert(arrCode, two, asArray)).rejects.toThrow(/structure/);
});

test("single-line JSON rows with one primitive array field grow cleanly to NDJSON", async () => {
  const code = `function items(text) {
    return text.trim().split("\\n").map(l => {
      const m = JSON.parse(l);
      return { id: m.id, title: m.subject, body: m.labels.join(",") };
    });
  }`;
  // One label on line 1, then a second line arrives
  const oneLabel = JSON.stringify({ id: "m1", subject: "Bike", labels: ["inbox"] }) + "\n";
  const twoLines =
    oneLabel + JSON.stringify({ id: "m2", subject: "Cake", labels: ["work", "urgent"] }) + "\n";
  const first1 = await convert(code, oneLabel);
  expect((await convert(code, twoLines, first1)).rows).toHaveLength(2);

  // Two labels on line 1 does not trigger Expected 2 entries, received 1
  const twoLabels = JSON.stringify({ id: "m1", subject: "Bike", labels: ["inbox", "work"] }) + "\n";
  const first2 = await convert(code, twoLabels);
  expect(first2.rows).toHaveLength(1);
  expect(
    (
      await convert(
        code,
        twoLabels + JSON.stringify({ id: "m2", subject: "Cake", labels: ["inbox"] }) + "\n",
        first2,
      )
    ).rows,
  ).toHaveLength(2);
});

test("multi-list sources keep per-list empty, count, CSV/HTML and selective detail checks", async () => {
  const multiCode = `function items() {
    const [a, b] = outputs();
    return [...JSON.parse(a), ...JSON.parse(b)].map(x => ({
      id: x.id,
      title: x.id,
      body: x.body,
      detail: x.cut ? x.id : undefined,
    }));
  }`;
  const manyB = Array.from({ length: 10 }, (_, i) => ({ id: `b${i}`, body: "ok" }));
  const initial = JSON.stringify([
    JSON.stringify([
      { id: "a1", body: "acc 1" },
      { id: "a2", body: "acc 2" },
      { id: "a3", body: "acc 3" },
    ]),
    JSON.stringify(manyB),
  ]);
  const first = await convert(multiCode, initial, undefined, false, undefined, { multi: true });
  expect(first.rows).toHaveLength(13);

  // Selective detail: when no row sets detail to truthy/string, zero detail targets are selected
  expect(await listTargets(multiCode, initial, false, true)).toEqual([]);
  // Shorthand `{ id, title, body, detail }` with undefined also stays selective
  const shorthandCode = `function items(text) {
    return JSON.parse(text).map(x => { const detail = x.cut ? x.id : undefined; return { id: x.id, title: x.id, body: x.body, detail }; });
  }`;
  expect(
    await listTargets(shorthandCode, JSON.stringify([{ id: "a1", body: "ok" }]), false),
  ).toEqual([]);
  // A string literal or comment containing "detail:" must not turn a non-selective reader into selective
  const titleDetailCode = `function items(text) {
    // detail: comment should not trigger selective mode
    return JSON.parse(text).map(x => ({ id: x.id, title: "Order detail: " + x.id, body: x.body }));
  }`;
  expect(
    await listTargets(titleDetailCode, JSON.stringify([{ id: "a1", body: "ok" }]), false),
  ).toHaveLength(1);

  // One list becoming [] is caught even when > half of total entries remain (13 -> 10)
  const emptyFirst = JSON.stringify([JSON.stringify([]), JSON.stringify(manyB)]);
  await expect(
    convert(multiCode, emptyFirst, first, false, undefined, { multi: true }),
  ).rejects.toThrow(/structure/);

  // Dropping entries in a counted multi-list source is caught
  const dropCode = `function items() {
    const [a] = outputs();
    return [JSON.parse(a)[0]].map(x => ({ id: x.id, title: x.id, body: x.body }));
  }`;
  await expect(
    convert(dropCode, initial, undefined, false, undefined, { multi: true }),
  ).rejects.toThrow(/Expected 13 entries/);

  // csv(i) and html(tag, i) work in multi-list mode, and HTML common checks hold
  const mixedCode = `function items() {
    return [
      ...csv(0).map(r => ({ id: "c-" + r.id, title: r.id, body: r.v })),
      ...html("li", 1).map(l => ({ id: "h-" + l.attrs.id, title: l.attrs.id, body: l.text })),
    ];
  }`;
  const mixed = JSON.stringify([
    "id,v\n1,ok\n",
    '<ul><li id="a"><i>Sat</i><b>New</b></li><li id="b"><i>Sun</i></li></ul>',
  ]);
  const mixedFirst = await convert(mixedCode, mixed, undefined, false, undefined, { multi: true });
  expect(mixedFirst.rows).toHaveLength(3);
  const mixedLost = JSON.stringify([
    "id,v\n1,ok\n",
    '<ul><li id="a">Sat</li><li id="b">Sun</li></ul>',
  ]);
  await expect(
    convert(mixedCode, mixedLost, mixedFirst, false, undefined, { multi: true }),
  ).rejects.toThrow(/structure/);
});
