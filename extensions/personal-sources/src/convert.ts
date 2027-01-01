import { createHash } from "node:crypto";
import variant from "@jitl/quickjs-singlefile-mjs-release-sync";
import { newQuickJSWASMModuleFromVariant } from "quickjs-emscripten-core";
import { parse } from "csv-parse/sync";
import { parseDocument } from "htmlparser2";

type ChildNode = ReturnType<typeof parseDocument>["children"][number];

export const hash = (value: string) => createHash("sha256").update(value).digest("hex");
export interface Row {
  id: string;
  title: string;
  body: string;
  date?: string;
  /** With this ID, a second command reads the whole entry. */
  detail?: string;
  /** Why it only has what the list says. */
  unread?: string;
}
/** The whole text of an entry. */
export interface Detail {
  text: string;
  /** What the list said when it was read. */
  of: string;
}
export interface Result {
  rows: Row[];
  /** The forms that occur in the input, such as the fields of a row. One that is not known yet is held back. */
  forms: string[];
  /** Forms that every entry seems to have. An entry without one of them has lost something. */
  common?: string[];
  /** By the `detail` of the rows. */
  details?: Record<string, Detail>;
}

interface Input {
  forms: string[];
  /** Stands for the whole input where it does not show by itself that its list is empty. */
  unproven?: string;
  /** How often each form occurs, where entries are not separate. */
  times?: Map<string, number>;
  count?: number;
  /** How many lines there are, if each is a JSON object and can be one entry. */
  lines?: number;
  csv?: { header: string[]; records: string[][] };
  html?: Element[];
}
interface Element {
  tag: string;
  attrs: Record<string, string>;
  children: (string | Element)[];
}

const isFeed = (text: string) => /^\s*<(\?xml|rss|feed)\b/i.test(text) && !/<html\b/i.test(text);

// Compare paths, including attributes, independently of repeated cards and their order.
function page(text: string): Input {
  const times = new Map<string, number>();
  let count = 0;
  function visit(nodes: ChildNode[], parent: string, depth: number): (string | Element)[] {
    if (depth > 64) throw new Error("HTML is nested too deeply");
    const out: (string | Element)[] = [];
    for (const node of nodes) {
      if (node.type === "text") out.push(node.data);
      if (node.type === "cdata") out.push(...visit(node.children, parent, depth));
      if (node.type !== "tag" || ["script", "style", "template"].includes(node.name)) continue;
      if (++count > 15000) throw new Error("Too many HTML elements");
      const attrs = Object.fromEntries(
        Object.entries(node.attribs).filter(([key]) => !key.startsWith("on")),
      );
      const path = hash(
        JSON.stringify([parent, node.name, Object.keys(attrs).sort(), attrs.class]),
      ).slice(0, 16);
      times.set(path, (times.get(path) ?? 0) + 1);
      out.push({ tag: node.name, attrs, children: visit(node.children, path, depth + 1) });
    }
    return out;
  }
  const html = visit(parseDocument(text, { xmlMode: isFeed(text) }).children, "", 0).filter(
    (v): v is Element => typeof v !== "string",
  );
  const forms = [...times.keys()].sort();
  return { html, forms, times, unproven: hash(JSON.stringify(forms)) };
}

function table(text: string, delimiter: string): Input {
  const [header, ...records] = parse(text, {
    delimiter,
    bom: true,
    skip_empty_lines: true,
  }) as string[][];
  if (!header?.length || header.some((x) => !x.trim()) || new Set(header).size !== header.length)
    throw new Error("Expected distinct CSV column names");
  const columns = hash(JSON.stringify([delimiter, header]));
  const forms = new Set([columns]);
  for (const row of records)
    for (const [i, value] of row.entries()) {
      const name = header[i]!;
      if (unit.test(name)) forms.add(hash(JSON.stringify([columns, name, value])));
      else if (!value.trim()) forms.add(hash(JSON.stringify([columns, name])));
    }
  return { csv: { header, records }, forms: [...forms], count: records.length };
}

const unit = /^(unit|units|currency)$/i;

function structure(value: unknown, depth = 0): string {
  if (depth > 64) throw new Error("JSON is nested too deeply");
  if (Array.isArray(value))
    return value.every((v) => !v || typeof v !== "object")
      ? "array"
      : hash(JSON.stringify([...new Set(value.map((v) => structure(v, depth + 1)))].sort()));
  if (value === null) return "null";
  if (typeof value === "string" && !value.trim()) return "blank";
  if (typeof value !== "object") return typeof value;
  const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return hash(
    JSON.stringify(
      entries.map(([k, v]) => [
        k,
        unit.test(k) && typeof v === "string" ? ["unit", v] : structure(v, depth + 1),
      ]),
    ),
  );
}

const plain = (text: string): Input => ({ forms: ["text"], unproven: hash(text) });

function linesOf(text: string): unknown[] | undefined {
  const lines = text.split("\n").filter((line) => line.trim());
  if (!lines.length) return undefined;
  try {
    const rows = lines.map((line) => (line.startsWith("{") ? JSON.parse(line) : null));
    return rows.every((r) => r && typeof r === "object" && !Array.isArray(r)) ? rows : undefined;
  } catch {
    return undefined;
  }
}

/** JSON with one list, or other text, such as one JSON value for each line. */
function json(text: string): Input {
  const list = (rows: unknown[], around: unknown): Input => ({
    forms: [...new Set([structure(around), ...rows.map((row) => structure(row))])],
    count: rows.length,
  });
  const parsed = linesOf(text);
  const lines = parsed?.length;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return parsed ? { forms: list(parsed, []).forms, lines } : { ...plain(text), lines };
  }
  if (Array.isArray(value)) return list(value, []);
  const object = value as Record<string, unknown>;
  const lists = Object.entries(object).filter((entry): entry is [string, unknown[]] =>
    Array.isArray(entry[1]),
  );
  const [name, rows] = lists[0] ?? [];
  if (lists.length !== 1 || !name || !rows || !rows.some((row) => typeof row === "object"))
    return { forms: list([value], []).forms, lines };
  return list(rows, { ...object, [name]: [] });
}

/** With `csv()`, a conversion says that the input is a table. Otherwise a comma can also be one in a sentence. */
function prepare(text: string, asTable: boolean): Input {
  const start = text.trimStart();
  if (start.startsWith("<")) return page(text);
  if (/^[[{]/.test(start)) return json(start);
  const first = start.split(/\r?\n/, 1)[0]!.replace(/"[^"]*"/g, "");
  const delimiter = first.match(/[;,\t]/)?.[0];
  if (!delimiter) return plain(text);
  try {
    return table(text, delimiter);
  } catch (error) {
    if (asTable) throw error;
    return plain(text);
  }
}

// These helpers run in the guest. No DOM, module loader or callback reaches the host.
const helpers = `
function csv() {
  if (!data.csv) throw Error("Expected CSV")
  const {header,records} = data.csv
  return records.map(row => Object.fromEntries(header.map((k,i) => [k,row[i]])))
}
function html(tag) {
  if (!data.html) throw Error("Expected HTML")
  function elements(nodes, name) {
    return nodes.flatMap(node => {
      if (typeof node === "string") return []
      const below = elements(node.children, name)
      return node.tag === name ? [element(node), ...below] : below
    })
  }
  function text(nodes) {
    return nodes.map(n => typeof n === "string" ? n : text(n.children)).join("")
  }
  function element(node) {
    return {
      attrs: node.attrs,
      get text() { return text(node.children).trim() },
      all(name) { return elements(node.children, name) },
      first(name) { return elements(node.children, name)[0] }
    }
  }
  return elements(data.html, tag)
}
`;

/** In milliseconds of its own work. By the clock, a busy computer or one that slept would stop a good conversion. */
const LONGEST = 1000;
const worked = () => {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
};

async function run(
  code: string,
  text: string,
  data: Input & { list?: number; row?: Row },
  call: string,
): Promise<unknown> {
  // One that ran out of memory or stack can be damaged. Another one takes two milliseconds.
  const module = await newQuickJSWASMModuleFromVariant(variant);
  const vm = module.newContext();
  try {
    vm.runtime.setMemoryLimit(32 * 1024 * 1024);
    vm.runtime.setMaxStackSize(128 * 1024);
    const end = worked() + LONGEST;
    let isLate = false;
    vm.runtime.setInterruptHandler(() => (isLate = worked() > end));
    for (const [key, value] of [
      ["sourceText", text],
      ["sourceData", JSON.stringify(data)],
    ] as const) {
      vm.newString(value).consume((handle) => vm.setProp(vm.global, key, handle));
    }
    const result = vm.evalCode(
      `"use strict"; const data = JSON.parse(sourceData);
${helpers}
${code}
;JSON.stringify(${call})`,
      "reader.js",
      { type: "global" },
    );
    if (result.error) {
      if (isLate) {
        result.error.dispose();
        throw new Error("The conversion worked for more than a second and was stopped");
      }
      const error = result.error.consume((e) => vm.dump(e)) as { message?: string } | null;
      // It can repeat what the source says, so it must not read like a message from Sowuu.
      const said = JSON.stringify(String(error?.message ?? "no message").slice(0, 300));
      throw new Error(`The conversion stopped with ${said}`);
    }
    const json = result.value.consume((v) => {
      if (vm.typeof(v) !== "string") throw new Error("items must return a list");
      return vm.getString(v);
    });
    if (json.length > 2_000_000) throw new Error("Too much text in the result");
    return JSON.parse(json) as unknown;
  } finally {
    try {
      vm.dispose();
    } catch {
      // The module goes with it.
    }
  }
}

const MOST = 5000;
/** `Date.parse` takes 31 February for a day in March. */
const isDay = (day: string) => {
  const time = Date.parse(day);
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(day);
};

function validate(
  value: unknown,
  { count, lines }: Input,
  allowEmpty: boolean,
  keys = new Set<string>(),
): Row[] {
  if (!Array.isArray(value)) throw new Error("items must return a list");
  if (!value.length && !allowEmpty) throw new Error("Unexpected empty list");
  if (keys.size + value.length > MOST) throw new Error(`More than ${MOST} entries`);
  if (count !== undefined && value.length !== count && value.length !== lines)
    throw new Error(`Expected ${count} entries, received ${value.length}`);
  return value.map((item: unknown, i) => {
    const { id, title: said, body, date, detail } = (item ?? {}) as Partial<Row>;
    // It becomes one line in lists and in a terminal.
    const title = typeof said === "string" ? said.replace(/[\s\p{Cc}]+/gu, " ").trim() : "";
    if (
      typeof id !== "string" ||
      !id.trim() ||
      /\p{Cc}|^(undefined|null|NaN)$/u.test(id) ||
      !title ||
      /\b(undefined|NaN)\b/.test(title) ||
      typeof body !== "string" ||
      !body.trim() ||
      /\b(undefined|NaN)\b/.test(body) ||
      (date !== undefined &&
        (typeof date !== "string" ||
          !/^\d{4}-\d\d-\d\d(?:T|$)/.test(date) ||
          !isDay(date.slice(0, 10)) ||
          !Number.isFinite(Date.parse(date))))
    )
      throw new Error(`Entry ${i + 1} needs a string id, title and body, and an ISO date if given`);
    if (detail && typeof detail !== "string")
      throw new Error(`Entry ${i + 1} needs a string as detail, the id for the second command`);
    if (keys.has(id)) throw new Error("Duplicate id");
    keys.add(id);
    return { id, title, body, ...(date !== undefined && { date }), ...(detail && { detail }) };
  });
}

export async function trial(code: string, text: string | string[], allowEmpty: boolean) {
  const result = await convert(code, text, undefined, allowEmpty);
  const again = await convert(code, text, undefined, allowEmpty);
  if (JSON.stringify(result) !== JSON.stringify(again))
    throw new Error("The same input gave different entries.");
  return result;
}

/** Whether an entry is now under another ID, while its own one means something else, as with row numbers. */
export function isMoved(before: Row[], after: Row[]): boolean {
  const content = ({ title, body, date }: Row) => JSON.stringify([title, body, date]);
  const titles = new Map(after.map((row) => [row.id, row.title]));
  const present = new Set(after.map(content));
  return before.some((row) => {
    const title = titles.get(row.id);
    return title !== undefined && title !== row.title && present.has(content(row));
  });
}

/** Calls `items(text, list)` once for each list of the source. */
export async function convert(
  code: string,
  text: string | string[],
  previous?: Result,
  allowEmpty = false,
  known: string[] = previous?.forms ?? [],
): Promise<Result> {
  const asTable = /\bcsv\s*\(/.test(code);
  const seen = new Set(known);
  const keys = new Set<string>();
  const all = { rows: [] as Row[], forms: [] as string[], common: [] as string[] };
  const lists = [text].flat();
  for (const [list, part] of lists.entries()) {
    // The first one has the same forms as the only one of another source.
    const named = (form: string) => (list ? `${list}:${form}` : form);
    let input = prepare(part, asTable);
    const answer = await run(code, part, { ...input, list }, "items(sourceText, data.list)");
    // Lines that only look like a table, such as an export with a heading above it.
    if (input.csv && !asTable && Array.isArray(answer) && answer.length !== input.count)
      input = plain(part);
    // Of several lists, one can be empty from the beginning. Later this is held back.
    const isOne = lists.length > 1 && !allowEmpty;
    const mayBeEmpty = allowEmpty || (isOne && (!previous || seen.has(named("empty"))));
    const rows = validate(answer, input, mayBeEmpty, keys);
    const forms = [
      ...input.forms,
      ...(!rows.length && input.unproven ? [input.unproven] : []),
      ...(!rows.length && isOne ? ["empty"] : []),
    ].map(named);
    if (previous) {
      const has = new Set(forms);
      const common = previous.common?.filter((form) =>
        list ? form.startsWith(`${list}:`) : !form.includes(":"),
      );
      // Growing from an empty text list into JSON lines is no change; losing a line or adding a field is.
      const isFromEmpty =
        !previous.rows.length && rows.length === input.lines && seen.has(named("text"));
      const dropped = Boolean(input.lines && rows.length < input.lines && !seen.has(named("text")));
      if (
        dropped ||
        (!isFromEmpty && forms.some((form) => !seen.has(form))) ||
        (rows.length && common?.some((form) => !has.has(form)))
      )
        throw new Error("Input structure changed");
    }
    all.rows.push(...rows);
    all.forms.push(...forms);
    for (const [form, n] of input.times ?? [])
      if (rows.length && n >= rows.length) all.common.push(named(form));
  }
  const { rows } = all;
  if (!rows.length && !allowEmpty) throw new Error("Unexpected empty list");
  if (previous) {
    if (rows.length && rows.length * 2 <= previous.rows.length)
      throw new Error("The list shrank by half or more");
    if (isMoved(previous.rows, rows)) throw new Error("Entries moved to other ids");
  }
  return all;
}

/** What `detail(text, row)` makes of the whole text of an entry replaces what the list said. */
export async function complete(code: string, row: Row, text: string): Promise<Row> {
  const data = { ...prepare(text, false), row };
  const call = "[detail(sourceText, data.row), detail(sourceText, data.row)]";
  const [more, again] = (await run(code, text, data, call)) as unknown[];
  if (!more || typeof more !== "object")
    throw new Error("detail must return what replaces the title, date or body");
  if (JSON.stringify(more) !== JSON.stringify(again))
    throw new Error("The same input gave different entries.");
  return validate([{ ...row, ...more, id: row.id, detail: row.detail }], { forms: [] }, false)[0]!;
}
