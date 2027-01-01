import { expect, test } from "vite-plus/test";
import { convert } from "../src/convert.ts";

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
