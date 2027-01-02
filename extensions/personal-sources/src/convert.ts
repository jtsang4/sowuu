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
  /** Raw JSON of a row that the conversion does not fully fit. */
  raw?: string;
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

interface RowField {
  form: string;
  name: string;
  samples: string[];
}
interface JsonRow {
  raw: string;
  /** An input with only this row, that many times. */
  alone: (times: number) => string;
  forms: string[];
  /** Field paths present on this row (even if null/blank), for detecting renamed fields (`common`). */
  present: string[];
  /** Whether any field on this row is null or blank. */
  hasEmpty: boolean;
  /** Newly-checkable field forms with readable paths and sample values. */
  fields: RowField[];
}
interface Input {
  forms: string[];
  /** Stands for the whole input where it does not show by itself that its list is empty. */
  unproven?: string;
  /** How often each form occurs (HTML paths, or JSON field presence across rows). */
  times?: Map<string, number>;
  count?: number;
  /** How many lines there are, if each is a JSON object and can be one entry. */
  lines?: number;
  csv?: { header: string[]; records: string[][] };
  html?: Element[];
  jsonRows?: JsonRow[];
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
      if (unit.test(name) && value.trim()) forms.add(hash(JSON.stringify([columns, name, value])));
    }
  return { csv: { header, records }, forms: [...forms], count: records.length };
}

const unit = /^(unit|units|currency)$/i;

/** Formats a raw JSON row inside a fenced code block that its content cannot close. */
export function rawSection(raw: string): string {
  let longest = 2;
  for (const run of raw.matchAll(/`+/g)) if (run[0].length > longest) longest = run[0].length;
  const fence = "`".repeat(longest + 1);
  return `The conversion does not fully fit this entry. The source says:\n\n${fence}json\n${raw}\n${fence}`;
}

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

/** Per-field forms (path and type, or unit value) and present paths of one JSON row. */
function rowShape(value: unknown): {
  forms: string[];
  present: string[];
  hasEmpty: boolean;
  fields: RowField[];
} {
  const forms = new Set<string>();
  const present = new Set<string>();
  const fields: RowField[] = [];
  let hasEmpty = false;
  const label = (path: string[]) => path.join(".").replaceAll(".[]", "[]");
  function visit(v: unknown, path: string[], inArray: boolean, depth: number) {
    if (depth > 64) throw new Error("JSON is nested too deeply");
    if (v === null || (typeof v === "string" && !v.trim())) {
      hasEmpty = true;
      return;
    }
    if (Array.isArray(v)) {
      const form = hash(JSON.stringify(["field", path, "array"]));
      forms.add(form);
      const samples: string[] = [];
      for (const item of v) {
        if (item && typeof item === "object") visit(item, [...path, "[]"], true, depth + 1);
        else if (item !== null && !(typeof item === "string" && !item.trim()))
          samples.push(typeof item === "string" ? item.trim() : String(item));
      }
      if (path.length && samples.length) fields.push({ form, name: label(path), samples });
      return;
    }
    if (typeof v !== "object") {
      const key = path.at(-1);
      const kind = key && unit.test(key) && typeof v === "string" ? ["unit", v] : [typeof v];
      const form = hash(JSON.stringify(["field", path, ...kind]));
      forms.add(form);
      if (path.length)
        fields.push({
          form,
          name: label(path),
          samples: [typeof v === "string" ? v.trim() : String(v)],
        });
      return;
    }
    for (const [k, child] of Object.entries(v)) {
      const next = [...path, k];
      if (!inArray) present.add(hash(JSON.stringify(["has", next])));
      visit(child, next, inArray, depth + 1);
    }
  }
  visit(value, [], false, 0);
  return { forms: [...forms], present: [...present], hasEmpty, fields };
}

/** Newly known JSON fields in `text` (not in `known`), and which of them have no value shown in `rows`. */
export function newFields(
  text: string | string[],
  known: string[],
  rows: Row[],
): { known: string[]; unseen: string[] } {
  const seen = new Set(known);
  const values = new Map<string, Set<string>>();
  const dateLike = new Set<string>();
  for (const [list, part] of [text].flat().entries()) {
    const named = (form: string) => (list ? `${list}:${form}` : form);
    const input = prepare(part, false);
    for (const row of input.jsonRows ?? []) {
      for (const { form, name, samples } of row.fields) {
        if (seen.has(named(form))) continue;
        const set = values.get(name) ?? new Set<string>();
        for (const sample of samples) {
          set.add(sample);
          if (/^\d{4}-\d\d-\d\d/.test(sample)) dateLike.add(name);
        }
        values.set(name, set);
      }
    }
  }
  const names = [...values.keys()].sort();
  if (!names.length) return { known: [], unseen: [] };
  const bodyText = rows.map((row) => `${row.title}\n${row.body}`).join("\n");
  const fullText = rows
    .map((row) => [row.title, row.body, row.date].filter(Boolean).join("\n"))
    .join("\n");
  const bodyLower = bodyText.toLowerCase();
  const unseen = names.filter((name) => {
    const haystack = dateLike.has(name) ? fullText : bodyText;
    const key = name.split(".").at(-1)!.toLowerCase();
    return ![...values.get(name)!].some((sample) =>
      sample === "true" || sample === "false"
        ? haystack.includes(sample) || bodyLower.includes(key)
        : haystack.includes(sample),
    );
  });
  return { known: names, unseen };
}

const plain = (text: string): Input => ({ forms: ["text"], unproven: hash(text) });

function linesOf(text: string): { value: unknown; raw: string }[] | undefined {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  if (!lines.length) return undefined;
  try {
    const rows = lines.map((raw) => (raw.startsWith("{") ? { raw, value: JSON.parse(raw) } : null));
    return rows.every((r): r is { value: unknown; raw: string } =>
      Boolean(r && r.value && typeof r.value === "object" && !Array.isArray(r.value)),
    )
      ? rows
      : undefined;
  } catch {
    return undefined;
  }
}

/** JSON with one list, or other text, such as one JSON value for each line. */
function json(text: string): Input {
  const build = (
    entries: (Pick<JsonRow, "raw" | "alone"> & { value: unknown })[],
    around: unknown,
  ): Input => {
    const times = new Map<string, number>();
    const jsonRows: JsonRow[] = entries.map(({ value, raw, alone }) => {
      const shape = rowShape(value);
      for (const p of shape.present) times.set(p, (times.get(p) ?? 0) + 1);
      return { raw, alone, ...shape };
    });
    return {
      forms: [hash(JSON.stringify(["around", structure(around)]))],
      times,
      jsonRows,
      count: entries.length,
    };
  };
  const parsed = linesOf(text);
  const lines = parsed?.length;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    if (!parsed) return { ...plain(text), lines };
    const built = build(
      parsed.map(({ value, raw }) => ({
        value,
        raw,
        alone: (times) => Array<string>(times).fill(raw).join("\n"),
      })),
      [],
    );
    return { forms: built.forms, times: built.times, jsonRows: built.jsonRows, lines };
  }
  if (Array.isArray(value))
    return build(
      value.map((row) => ({
        value: row,
        raw: JSON.stringify(row),
        alone: (times) => JSON.stringify(Array(times).fill(row)),
      })),
      [],
    );
  if (value && typeof value === "object") {
    const object = value as Record<string, unknown>;
    const lists = Object.entries(object).filter((entry): entry is [string, unknown[]] =>
      Array.isArray(entry[1]),
    );
    const [name, rows] = lists[0] ?? [];
    if (lists.length === 1 && name && rows && rows.some((row) => row && typeof row === "object")) {
      const around = { ...object, [name]: [] };
      return build(
        rows.map((row) => ({
          value: row,
          raw: JSON.stringify(row),
          alone: (times) => JSON.stringify({ ...around, [name]: Array(times).fill(row) }),
        })),
        around,
      );
    }
  }
  const raw = parsed?.[0]?.raw ?? JSON.stringify(value);
  const built = build([{ value, raw, alone: (times) => Array(times).fill(raw).join("\n") }], []);
  return { forms: built.forms, times: built.times, jsonRows: built.jsonRows, lines };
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
  data: {
    csv?: Input["csv"];
    html?: Input["html"];
    list?: number;
    row?: Row;
    alone?: [string, string][];
  },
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
/** Rows that a conversion gets one by one in the same engine. */
const AT_ONCE = 500;
/** From here on a list that lost half of its entries was probably cut off. */
const LONG = 10;
/** `Date.parse` takes 31 February for a day in March. */
const isDay = (day: string) => {
  const time = Date.parse(day);
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(day);
};

const shown = (nodes: (string | Element)[]): string =>
  nodes
    .map((node) =>
      typeof node === "string"
        ? node
        : [...Object.values(node.attrs), shown(node.children)].join(" "),
    )
    .join(" ");
/** What a source says, in a page without its scripts. */
const sourceOf = (text: string, html?: Element[]) =>
  /undefined|NaN/.test(text) ? plainly(html ? shown(html) : text) : "";
/** Without the marks of JSON and CSV. */
const plainly = (text: string) =>
  text
    .replace(/\\u([\da-f]{4})/gi, (_, code: string) => String.fromCharCode(parseInt(code, 16)))
    .replace(/\\[nrt]/g, " ")
    .replace(/[\\"]/g, "")
    .replace(/\s+/g, " ")
    .trim();
/** Whether it has what JavaScript writes for a missing value, and the source does not say that in the same place. */
function isMissing(value: string, source: string): boolean {
  const words = plainly(value).split(" ");
  return words.some((word, i) => {
    if (!/\b(undefined|NaN)\b/.test(word)) return false;
    const near = [words.slice(i - 1, i + 1), words.slice(i, i + 2)].filter((two) => two.length > 1);
    if (near.length) return !near.some((two) => source.includes(two.join(" ")));
    return !new RegExp(`(^|[^\\w ] ?)${word.replace(/\W/g, "\\$&")}( ?[^\\w ]|$)`).test(source);
  });
}
const isLacking = ({ title, body }: Row, source: string) =>
  !body.trim() || isMissing(title, source) || isMissing(body, source);
const oneLine = (title: unknown) =>
  typeof title === "string" ? title.replace(/[\s\p{Cc}]+/gu, " ").trim() : "";
const incomplete = (index: number) =>
  new Error(`Entry ${index + 1} needs a string id, title and body, and an ISO date if given`);

function validate(
  value: unknown,
  { count, lines }: Pick<Input, "count" | "lines">,
  allowEmpty: boolean,
  keys = new Set<string>(),
  source = "",
  /** An entry that lacks something gets its raw row later. */
  allowLacking = false,
): Row[] {
  if (!Array.isArray(value)) throw new Error("items must return a list");
  if (!value.length && !allowEmpty) throw new Error("Unexpected empty list");
  if (keys.size + value.length > MOST) throw new Error(`More than ${MOST} entries`);
  if (count !== undefined && value.length !== count && value.length !== lines)
    throw new Error(`Expected ${count} entries, received ${value.length}`);
  return value.map((item: unknown, i) => {
    const { id, title: said, body, date, detail } = (item ?? {}) as Partial<Row>;
    // It becomes one line in lists and in a terminal.
    const title = oneLine(said);
    const text = allowLacking && (body === undefined || body === null) ? "" : body;
    if (
      typeof id !== "string" ||
      !id.trim() ||
      /\p{Cc}|^(undefined|null|NaN)$/u.test(id) ||
      !title ||
      typeof text !== "string" ||
      (!allowLacking && isLacking({ id, title, body: text }, source)) ||
      (date !== undefined &&
        (typeof date !== "string" ||
          !/^\d{4}-\d\d-\d\d(?:T|$)/.test(date) ||
          !isDay(date.slice(0, 10)) ||
          !Number.isFinite(Date.parse(date))))
    )
      throw incomplete(i);
    if (detail && typeof detail !== "string")
      throw new Error(`Entry ${i + 1} needs a string as detail, the id for the second command`);
    if (keys.has(id)) throw new Error("Duplicate id");
    keys.add(id);
    return {
      id,
      title,
      body: text,
      ...(date !== undefined && { date }),
      ...(detail && { detail }),
    };
  });
}

export async function trial(code: string, text: string | string[], allowEmpty: boolean) {
  const result = await convert(code, text, undefined, allowEmpty);
  // As the next check does, so that nothing is accepted here that stops there.
  const again = await convert(code, text, result, allowEmpty);
  if (JSON.stringify(result.rows) !== JSON.stringify(again.rows))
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
    const answer = await run(
      code,
      part,
      { csv: input.csv, html: input.html, list },
      "items(sourceText, data.list)",
    );
    // Lines that only look like a table, such as an export with a heading above it.
    if (input.csv && !asTable && Array.isArray(answer) && answer.length !== input.count)
      input = plain(part);
    // Of several lists, one can be empty from the beginning. Later this is held back.
    const isOne = lists.length > 1 && !allowEmpty;
    const mayBeEmpty = allowEmpty || (isOne && (!previous || seen.has(named("empty"))));
    // Such an entry gets its raw row below.
    const canShowRaw = Boolean(previous && input.jsonRows?.length);
    const source = sourceOf(part, input.html);
    const rows = validate(answer, input, mayBeEmpty, keys, source, canShowRaw);
    // A conversion can skip lines on purpose, such as one conversation. That is known from the first input.
    const skips = Boolean(input.lines && rows.length < input.lines);
    const listForms = [
      ...input.forms,
      ...(!rows.length && input.unproven ? [input.unproven] : []),
      ...(!rows.length && isOne ? ["empty"] : []),
    ].map(named);
    const rowForms = [...new Set(input.jsonRows?.flatMap((row) => row.forms.map(named)) ?? [])];
    const common = previous?.common?.filter((form) =>
      list ? form.startsWith(`${list}:`) : !form.includes(":"),
    );
    let isFromEmpty = false;
    if (previous) {
      const has = new Set([...listForms, ...[...(input.times?.keys() ?? [])].map(named)]);
      // A program can say "No messages" until there is one. What a row looks like is known from then on.
      isFromEmpty =
        ["none", "text"].every((form) => previous.forms.includes(named(form))) &&
        rows.length > 0 &&
        rows.length === input.jsonRows?.length &&
        !seen.has(named("rows"));
      const dropped = skips && !seen.has(named("skips"));
      const unknown =
        input.jsonRows?.filter((row) => row.forms.some((form) => !seen.has(named(form)))) ?? [];
      // One or two rows can all lack an optional field. A renamed one also brings a field that is not known.
      const isByChance =
        input.jsonRows && !unknown.length && Math.min(rows.length, previous.rows.length) < 3;
      if (
        dropped ||
        (!isFromEmpty && listForms.some((form) => !seen.has(form))) ||
        (rows.length && !isByChance && common?.some((form) => !has.has(form)))
      )
        throw new Error("Input structure changed");
      const lacking = new Set(
        canShowRaw ? rows.filter((row) => isLacking(row, source)).map((row) => row.id) : [],
      );
      const news = isFromEmpty ? [] : unknown;
      if (input.jsonRows && (news.length || lacking.size)) {
        const prefix = list ? `${list}:` : "";
        const usual = common?.map((form) => form.slice(prefix.length)) ?? [];
        const isWhole = (row: JsonRow) => usual.every((form) => row.present.includes(form));
        const isLikely = (row: JsonRow) => row.hasEmpty || !isWhole(row);
        const others = lacking.size ? input.jsonRows.filter((row) => !news.includes(row)) : [];
        const candidates = [
          ...news,
          ...others.filter(isLikely),
          ...others.filter((row) => !isLikely(row)),
        ];
        /** The ID of each row by itself. One that differs for a second copy, such as its number, says nothing. */
        const alone = async (some: JsonRow[]) =>
          (await run(
            code,
            "",
            { list, alone: some.map((row) => [row.alone(1), row.alone(2)]) },
            `data.alone.map(([one, two]) => {
              const ids = [one, two].map((t) => items(t, data.list).map((x) => x.id))
              return ids[0].length < 2 && ids[1].every((id) => id === ids[0][0]) ? ids[0] : null
            })`,
          )) as (unknown[] | null)[];
        const byId = new Map(rows.map((row) => [row.id, row]));
        const matched = new Set<Row>();
        let kept: JsonRow[] | undefined;
        for (let from = 0; from < candidates.length; from += AT_ONCE) {
          const isDone = ![...lacking].some((id) => !byId.get(id)!.raw);
          if (from >= news.length && isDone) break;
          const some = candidates.slice(from, from + AT_ONCE);
          const answers = await alone(some);
          for (const [i, row] of some.entries()) {
            const id = answers[i]?.[0];
            const target = typeof id === "string" ? byId.get(id) : undefined;
            if (from + i < news.length) {
              if (skips && answers[i]?.length === 0) {
                // Skipped. With the fields of one that is kept, no renamed field was the reason.
                if (!kept) {
                  const old = input.jsonRows.filter((row) => !news.includes(row)).slice(0, AT_ONCE);
                  const all = await alone(old);
                  kept = old.filter((_, i) => all[i]?.length);
                }
                if (kept.some((old) => old.present.every((form) => row.present.includes(form))))
                  continue;
              }
              if (!target || matched.has(target)) throw new Error("Input structure changed");
              matched.add(target);
              target.raw = row.raw;
            } else if (target && lacking.has(target.id)) target.raw ??= row.raw;
          }
        }
      }
      const bad = rows.findIndex((row) => lacking.has(row.id) && !row.raw);
      if (bad !== -1) throw incomplete(bad);
    }
    all.rows.push(...rows);
    all.forms.push(
      ...listForms,
      ...(skips ? [named("skips")] : []),
      ...(rows.length ? [] : [named("none")]),
      ...(rows.length && input.jsonRows ? [named("rows")] : []),
      ...(!previous || isFromEmpty ? rowForms : rowForms.filter((form) => seen.has(form))),
    );
    const total = input.jsonRows ? input.jsonRows.length : rows.length;
    const prevCommon = new Set(common ?? []);
    for (const [form, n] of input.times ?? [])
      if (rows.length && n >= total && (!prevCommon.size || prevCommon.has(named(form))))
        all.common.push(named(form));
  }
  const { rows } = all;
  if (!rows.length && !allowEmpty) throw new Error("Unexpected empty list");
  if (previous) {
    // A short one, such as the appointments of a week, often does. What is gone stays here and says so.
    if (rows.length && previous.rows.length >= LONG && rows.length * 2 <= previous.rows.length)
      throw new Error("The list shrank by half or more");
    if (isMoved(previous.rows, rows)) throw new Error("Entries moved to other ids");
  }
  return all;
}

/** What `detail(text, row)` makes of the whole text of an entry replaces what the list said. */
export async function complete(code: string, row: Row, text: string): Promise<Row> {
  const base: Row = {
    id: row.id,
    title: row.title,
    body: row.body,
    ...(row.date !== undefined && { date: row.date }),
    ...(row.detail && { detail: row.detail }),
  };
  const input = prepare(text, false);
  const data = { csv: input.csv, html: input.html, row: base };
  const call = "[detail(sourceText, data.row), detail(sourceText, data.row)]";
  const [more, again] = (await run(code, text, data, call)) as unknown[];
  if (!more || typeof more !== "object")
    throw new Error("detail must return what replaces the title, date or body");
  if (JSON.stringify(more) !== JSON.stringify(again))
    throw new Error("The same input gave different entries.");
  const whole: Partial<Row> = { ...base, ...more, id: row.id, detail: row.detail };
  const done = validate(
    [whole],
    {},
    false,
    undefined,
    // What the list says stays as it is, also where it lacks something.
    sourceOf([input.html ? shown(input.html) : text, row.title, row.body].join("\n")),
    Boolean(row.raw) && !String(whole.body ?? "").trim(),
  )[0]!;
  return row.raw ? { ...done, raw: row.raw } : done;
}
