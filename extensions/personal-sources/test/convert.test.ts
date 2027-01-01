import { expect, test, vi } from "vite-plus/test";
import { convert, trial } from "../src/convert.ts";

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
  ).rejects.toThrow(
    /The conversion (?:stopped with ".+"|worked for more than a second and was stopped)/,
  );
  expect((await convert(make('"fine"'), "text")).rows[0]?.body).toBe("fine");
  await expect(trial(make("String(Math.random())"), "text", false)).rejects.toThrow(/different/);
});

test("a conversion that never ends is stopped and says so", async () => {
  await expect(convert("function items() { for (;;); }", "x")).rejects.toThrow(
    "The conversion worked for more than a second and was stopped",
  );
});

test("a busy computer, or one that slept, does not stop a conversion", async () => {
  // An hour passes with every look at the clock.
  let now = Date.now();
  const clock = vi.spyOn(Date, "now").mockImplementation(() => (now += 3_600_000));
  const slow =
    "function items(text) { for (let i = 0; i < 300000; i++); return [{ id: 'a', title: 'A', body: text }] }";
  const { rows } = await convert(slow, "fine").finally(() => clock.mockRestore());
  expect(rows[0]?.body).toBe("fine");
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

test("each list of a program is converted and checked by itself", async () => {
  const code = `function items(text, list) {
    return JSON.parse(text).map(x=>({id:list+x.ref,title:x.ref,body:x.note}))}`;
  const rows = (...refs: string[]) => JSON.stringify(refs.map((ref) => ({ ref, note: "n" })));
  const first = await convert(code, [rows("a", "b", "c"), "[]"]);
  expect(first.rows.map((row) => row.id)).toEqual(["0a", "0b", "0c"]);
  // The first list of several is known by what it was before there were more.
  const one = await convert(code, rows("a", "b", "c"));
  expect(one.forms).toEqual(first.forms.filter((form) => !form.startsWith("1:")));

  const full = await convert(code, [rows("a", "b", "c"), rows("d")]);
  expect(full.rows.map((row) => row.id)).toEqual(["0a", "0b", "0c", "1d"]);
  // The total hardly shrinks, but a list that had entries has none.
  await expect(convert(code, [rows("a", "b", "c"), "[]"], full)).rejects.toThrow(/empty/);
  const other = JSON.stringify([{ ref: "d", note: "n", unit: "ml" }]);
  await expect(convert(code, [rows("a", "b", "c"), other], full)).rejects.toThrow(/structure/);
  await expect(convert(code, ["[]", "[]"])).rejects.toThrow(/empty/);
  const same = code.replace("list+x.ref", "x.ref");
  await expect(convert(same, [rows("a"), rows("a")])).rejects.toThrow(/Duplicate/);
});

test("where each line is an entry, a list may grow from none or one", async () => {
  const code = `function items(text) { return text.startsWith("{")
    ? text.trim().split("\\n").map(l=>JSON.parse(l)).map(x=>({id:x.id,title:x.id,body:x.to.join()+"."})) : [] }`;
  const line = (id: string, ...to: string[]) => JSON.stringify({ id, to }) + "\n";
  for (const to of [[], ["ann"], ["ann", "ben"]]) {
    const one = await convert(code, line("a", ...to));
    expect(one.rows).toHaveLength(1);
    expect((await convert(code, line("a", ...to) + line("b", "cy"), one)).rows).toHaveLength(2);
  }
  const none = await convert(code, "No messages", undefined, true);
  expect((await convert(code, line("a", "ann"), none, true)).rows).toHaveLength(1);
  // A reader that loses a line is still noticed.
  const loses = code.replace('.split("\\n")', '.split("\\n").slice(0,1)');
  const one = await convert(loses, line("a", "ann"));
  await expect(convert(loses, line("a", "ann") + line("b", "cy"), one)).rejects.toThrow(
    /structure/,
  );
  // A new field on a later JSON line is noticed, just as in a JSON array.
  const base = await convert(code, line("a", "ann") + line("b", "cy"));
  const withAttachment = JSON.stringify({ id: "c", to: ["dan"], attachment: "/docs/a.pdf" }) + "\n";
  await expect(
    convert(code, line("a", "ann") + line("b", "cy") + withAttachment, base),
  ).rejects.toThrow(/structure/);
});
