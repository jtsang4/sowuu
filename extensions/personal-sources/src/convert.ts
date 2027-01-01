import { createHash } from "node:crypto";
import variant from "@jitl/quickjs-singlefile-mjs-release-sync";
import {
  newQuickJSWASMModuleFromVariant,
  shouldInterruptAfterDeadline,
} from "quickjs-emscripten-core";
import { parse } from "csv-parse/sync";
import { parseDocument } from "htmlparser2";

type ChildNode = ReturnType<typeof parseDocument>["children"][number];

export const hash = (value: string) => createHash("sha256").update(value).digest("hex");
export interface Row {
  id: string;
  title: string;
  body: string;
  date?: string;
}
export interface DetailTarget {
  rowId: string;
  targetId: string;
  sig: string;
}
export interface Result {
  rows: Row[];
  /** The forms that occur in the input, such as the fields of a row. One that is not known yet is held back. */
  forms: string[];
  /** Forms that every entry seems to have. An entry without one of them has lost something. */
  common?: string[];
}
export interface ConvertOptions {
  details?: Record<string, string>;
  multi?: boolean;
}

interface PartData {
  csv?: { header: string[]; records: string[][] };
  html?: Element[];
}
interface Input {
  forms: string[];
  /** Stands for the whole input where it does not show by itself that its list is empty. */
  unproven?: string;
  /** How often each form occurs, where entries are not separate. */
  times?: Map<string, number>;
  /** Precomputed common forms for multi-list HTML parts. */
  partCommon?: string[];
  count?: number;
  /** Single-line object with one non-object array (e.g. labels) may be one NDJSON item rather than a wrapper. */
  singleObjectForm?: string;
  /** Multi-line NDJSON objects, used to allow 1-line JSON -> NDJSON growth without breaking legacy forms. */
  ndjson?: Record<string, unknown>[];
  /** Multi-list NDJSON parts by index, for 1-line JSON -> NDJSON growth per list. */
  multiNdjson?: Map<number, Record<string, unknown>[]>;
  csv?: { header: string[]; records: string[][] };
  html?: Element[];
  outputs?: string[];
  parts?: PartData[];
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
    return hash(JSON.stringify([...new Set(value.map((v) => structure(v, depth + 1)))].sort()));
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

const EMPTY_ARRAY_FORM = structure([]);

function collectUnits(
  value: unknown,
  out: Map<string, Set<string>>,
  depth = 0,
): Map<string, Set<string>> {
  if (depth > 64 || !value || typeof value !== "object") return out;
  if (Array.isArray(value)) {
    for (const item of value) collectUnits(item, out, depth + 1);
    return out;
  }
  for (const [k, v] of Object.entries(value)) {
    if (unit.test(k) && typeof v === "string") {
      const key = k.toLowerCase();
      let set = out.get(key);
      if (!set) out.set(key, (set = new Set()));
      set.add(v);
    } else {
      collectUnits(v, out, depth + 1);
    }
  }
  return out;
}

function unitForms(value: unknown): string[] {
  const units = collectUnits(value, new Map());
  const forms: string[] = [];
  for (const [k, values] of units) {
    for (const v of values) forms.push(hash(JSON.stringify(["unit", k, v])));
  }
  return forms;
}

function envelopeFormsOf(row: Record<string, unknown>): string[] | null {
  const lists = Object.entries(row).filter((entry): entry is [string, unknown[]] =>
    Array.isArray(entry[1]),
  );
  const [name, elems] = lists[0] ?? [];
  if (lists.length !== 1 || !name || !elems) return null;
  return [...new Set([structure({ ...row, [name]: [] }), ...elems.map((item) => structure(item))])];
}

function matchesSingleObject(
  row: Record<string, unknown>,
  seen: Set<string>,
  prefix: string,
): boolean {
  if (seen.has(prefix + structure(row))) return true;
  const env = envelopeFormsOf(row);
  return env !== null && env.every((form) => seen.has(prefix + form));
}

function ndjsonMatchesPrevious(
  rows: Record<string, unknown>[],
  seen: Set<string>,
  prefix: string,
): boolean {
  if (seen.has(prefix + EMPTY_ARRAY_FORM)) return false;
  const matched = rows.filter((row) => matchesSingleObject(row, seen, prefix));
  if (matched.length === 0) return false;
  const matchedUnits = new Map<string, Set<string>>();
  for (const row of matched) collectUnits(row, matchedUnits);
  if (matchedUnits.size > 0) {
    for (const row of rows) {
      const rowUnits = collectUnits(row, new Map());
      for (const [k, values] of rowUnits) {
        const allowed = matchedUnits.get(k);
        if (!allowed) continue;
        for (const v of values) {
          if (!allowed.has(v)) return false;
        }
      }
    }
  }
  return true;
}

/** JSON with one list, newline-delimited JSON objects, or a single JSON object. */
function json(text: string): Input | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    const lines = text.split(/\r?\n/).filter((line) => line.trim());
    if (lines.length < 2) return null;
    const rows: Record<string, unknown>[] = [];
    for (const line of lines) {
      let item: unknown;
      try {
        item = JSON.parse(line);
      } catch {
        return null;
      }
      if (!item || typeof item !== "object" || Array.isArray(item)) return null;
      rows.push(item as Record<string, unknown>);
    }
    return { forms: ["text"], unproven: hash(text), ndjson: rows };
  }
  const list = (rows: unknown[], around: unknown): Input => ({
    forms: [...new Set([structure(around), ...rows.map((row) => structure(row))])],
    count: rows.length,
  });
  if (Array.isArray(value)) return list(value, []);
  if (!value || typeof value !== "object") return { forms: [structure(value)] };
  const object = value as Record<string, unknown>;
  const lists = Object.entries(object).filter((entry): entry is [string, unknown[]] =>
    Array.isArray(entry[1]),
  );
  const [name, rows] = lists[0] ?? [];
  if (lists.length !== 1 || !name || !rows) {
    return { forms: [structure(value)] };
  }
  const result = list(rows, { ...object, [name]: [] });
  if (!text.trim().includes("\n") && !rows.some((r) => r !== null && typeof r === "object")) {
    result.singleObjectForm = structure(value);
  }
  return result;
}

/** With `csv()`, a conversion says that the input is a table. Otherwise a comma can also be one in a sentence. */
function prepare(text: string, asTable: boolean): Input {
  const start = text.trimStart();
  if (start.startsWith("<")) return page(text);
  if (/^[[{]/.test(start)) return json(start) ?? plain(text);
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

function prepareMulti(text: string, asTable: boolean, allowEmpty: boolean): Input {
  const raw = JSON.parse(text) as unknown;
  if (!Array.isArray(raw) || !raw.every((p) => typeof p === "string")) {
    throw new Error("Expected array of program outputs");
  }
  const forms: string[] = [];
  const partCommon: string[] = [];
  const multiNdjson = new Map<number, Record<string, unknown>[]>();
  const parts: PartData[] = [];
  let totalCount = 0;
  let allCounted = raw.length > 0;

  for (const [i, part] of raw.entries()) {
    const parsed = prepare(part, asTable);
    parts.push({
      ...(parsed.csv && { csv: parsed.csv }),
      ...(parsed.html && { html: parsed.html }),
    });
    if (parsed.ndjson) {
      multiNdjson.set(i, parsed.ndjson);
      forms.push(`${i}:ndjson`);
      const units = new Set<string>();
      for (const row of parsed.ndjson) for (const u of unitForms(row)) units.add(u);
      for (const u of units) forms.push(`${i}:${u}`);
      allCounted = false;
    } else {
      for (const form of parsed.forms) forms.push(`${i}:${form}`);
      if (parsed.count === 0 && !allowEmpty) forms.push(`${i}:empty`);
      if (!part.trim() && parsed.unproven) forms.push(`${i}:${parsed.unproven}`);
      if (parsed.count !== undefined && !parsed.singleObjectForm) totalCount += parsed.count;
      else allCounted = false;
    }
    if (parsed.times && parsed.times.size > 0) {
      const maxCount = Math.max(...parsed.times.values());
      for (const [path, n] of parsed.times) {
        if (n >= maxCount) partCommon.push(`${i}:${path}`);
      }
    }
  }
  return {
    forms: [...new Set(forms)],
    ...(partCommon.length > 0 && { partCommon }),
    ...(allCounted && { count: totalCount }),
    ...(multiNdjson.size > 0 && { multiNdjson }),
    outputs: raw,
    parts,
    unproven: hash(text),
  };
}

// These helpers run in the guest. No DOM, module loader or callback reaches the host.
const helpers = `
function detail(id) {
  return Object.prototype.hasOwnProperty.call(sourceDetails, String(id))
    ? sourceDetails[String(id)]
    : undefined;
}
function outputs() {
  return Array.isArray(data.outputs) ? data.outputs.slice() : [sourceText];
}
function csv(index) {
  const src = index === undefined ? data.csv : data.parts?.[index]?.csv;
  if (!src) throw Error("Expected CSV")
  const {header,records} = src
  return records.map(row => Object.fromEntries(header.map((k,i) => [k,row[i]])))
}
function html(tag, index) {
  const root = index === undefined ? data.html : data.parts?.[index]?.html;
  if (!root) throw Error("Expected HTML")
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
  return elements(root, tag)
}
`;

async function run(
  code: string,
  text: string,
  input: Input,
  details: Record<string, string> = {},
  markUndefinedDetail = false,
): Promise<unknown> {
  // One that ran out of memory or stack can be damaged. Another one takes two milliseconds.
  const module = await newQuickJSWASMModuleFromVariant(variant);
  // Omit internal host-only fields from the serialized guest payload.
  const guestData = {
    ...(input.csv && { csv: input.csv }),
    ...(input.html && { html: input.html }),
    ...(input.outputs && { outputs: input.outputs }),
    ...(input.parts && { parts: input.parts }),
  };
  const vm = module.newContext();
  try {
    vm.runtime.setMemoryLimit(32 * 1024 * 1024);
    vm.runtime.setMaxStackSize(128 * 1024);
    vm.runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + 500));
    for (const [key, value] of [
      ["sourceText", text],
      ["sourceData", JSON.stringify(guestData)],
      ["sourceDetailsJson", JSON.stringify(details)],
    ] as const) {
      vm.newString(value).consume((handle) => vm.setProp(vm.global, key, handle));
    }
    const serialize = markUndefinedDetail
      ? `(() => { const __r = items(sourceText); return JSON.stringify(Array.isArray(__r) ? __r.map(x => (x && typeof x === "object" && Object.prototype.hasOwnProperty.call(x, "detail") && x.detail === undefined) ? Object.assign({}, x, { detail: false }) : x) : __r); })()`
      : `JSON.stringify(items(sourceText))`;
    const result = vm.evalCode(
      `"use strict"; const data = JSON.parse(sourceData); const sourceDetails = JSON.parse(sourceDetailsJson);
${helpers}
${code}
;${serialize}`,
      "reader.js",
      { type: "global" },
    );
    if (result.error) {
      const error = result.error.consume((e) => vm.dump(e)) as { message?: string } | null;
      // It can repeat what the source says, so it must not read like a message from Sowuu.
      const said = JSON.stringify(String(error?.message ?? "no message").slice(0, 300));
      throw new Error(`The conversion stopped with ${said}`);
    }
    const jsonText = result.value.consume((v) => {
      if (vm.typeof(v) !== "string") throw new Error("items must return a list");
      return vm.getString(v);
    });
    if (jsonText.length > 2_000_000) throw new Error("Too much text in the result");
    return JSON.parse(jsonText) as unknown;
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

interface RawRow extends Partial<Row> {
  detail?: unknown;
}

function validate(
  value: unknown,
  input: Input,
  allowEmpty: boolean,
): { rows: Row[]; explicitDetails: Map<string, string | boolean> } {
  if (!Array.isArray(value)) throw new Error("items must return a list");
  if (!value.length && !allowEmpty) throw new Error("Unexpected empty list");
  if (value.length > MOST) throw new Error(`More than ${MOST} entries`);
  if (input.count !== undefined && value.length !== input.count)
    throw new Error(`Expected ${input.count} entries, received ${value.length}`);
  const keys = new Set<string>();
  const explicitDetails = new Map<string, string | boolean>();
  const rows = value.map((item: unknown, i) => {
    const { id, title: said, body, date, detail } = (item ?? {}) as RawRow;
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
    if (keys.has(id)) throw new Error("Duplicate id");
    keys.add(id);
    if (detail !== undefined) {
      if (typeof detail !== "boolean" && typeof detail !== "string")
        throw new Error(`Entry ${i + 1} detail must be a boolean or string id`);
      explicitDetails.set(id, detail);
    }
    return { id, title, body, ...(date !== undefined && { date }) };
  });
  return { rows, explicitDetails };
}

export async function trial(
  code: string,
  text: string,
  allowEmpty: boolean,
  options?: ConvertOptions,
) {
  const result = await convert(code, text, undefined, allowEmpty, undefined, options);
  const again = await convert(code, text, undefined, allowEmpty, undefined, options);
  if (JSON.stringify(result) !== JSON.stringify(again))
    throw new Error("The same input gave different entries.");
  return result;
}

/** Pass 1 for `--detail`: identifies which entries need a second command and hashes their list summary. */
export async function listTargets(
  code: string,
  text: string,
  allowEmpty: boolean,
  multi = false,
): Promise<DetailTarget[]> {
  const asTable = /\bcsv\s*\(/.test(code);
  let input = multi ? prepareMulti(text, asTable, allowEmpty) : prepare(text, asTable);
  const answer = await run(code, text, input, {}, true);
  if (!multi && input.csv && !asTable && Array.isArray(answer) && answer.length !== input.count)
    input = plain(text);
  if (
    !multi &&
    input.singleObjectForm &&
    Array.isArray(answer) &&
    answer.length === 1 &&
    input.count !== 1
  )
    input = { forms: [input.singleObjectForm] };
  const { rows, explicitDetails } = validate(answer, input, allowEmpty);
  const selective = explicitDetails.size > 0;
  const targets: DetailTarget[] = [];
  for (const row of rows) {
    const sig = hash(JSON.stringify(row));
    if (!selective) {
      targets.push({ rowId: row.id, targetId: row.id, sig });
      continue;
    }
    const chosen = explicitDetails.get(row.id);
    if (chosen === true) targets.push({ rowId: row.id, targetId: row.id, sig });
    else if (typeof chosen === "string" && chosen.trim())
      targets.push({ rowId: row.id, targetId: chosen, sig });
  }
  return targets;
}

/** Whether an entry is now under another ID, while its own one means something else, as with row numbers. */
function isMoved(before: Row[], after: Row[]): boolean {
  const content = ({ title, body, date }: Row) => JSON.stringify([title, body, date]);
  const titles = new Map(after.map((row) => [row.id, row.title]));
  const present = new Set(after.map(content));
  return before.some((row) => {
    const title = titles.get(row.id);
    return title !== undefined && title !== row.title && present.has(content(row));
  });
}

function formAllowed(
  form: string,
  input: Input,
  seen: Set<string>,
  previous: Result,
  ndjsonOk: { single?: boolean; multi: Map<number, boolean> },
): boolean {
  if (seen.has(form)) return true;
  if (form === "text" && input.ndjson) {
    if (ndjsonOk.single === undefined) {
      ndjsonOk.single =
        previous.forms.includes("text") || ndjsonMatchesPrevious(input.ndjson, seen, "");
    }
    return ndjsonOk.single;
  }
  if (input.multiNdjson) {
    const colon = form.indexOf(":");
    if (colon > 0) {
      const idx = Number(form.slice(0, colon));
      const rows = input.multiNdjson.get(idx);
      if (rows) {
        if (previous.forms.includes(`${idx}:ndjson`)) {
          return previous.forms.includes(form);
        }
        let ok = ndjsonOk.multi.get(idx);
        if (ok === undefined) {
          ok = ndjsonMatchesPrevious(rows, seen, `${idx}:`);
          ndjsonOk.multi.set(idx, ok);
        }
        return ok;
      }
    }
  }
  return false;
}

export async function convert(
  code: string,
  text: string,
  previous?: Result,
  allowEmpty = false,
  known: string[] = previous?.forms ?? [],
  options: ConvertOptions = {},
): Promise<Result> {
  const { details = {}, multi = false } = options;
  const asTable = /\bcsv\s*\(/.test(code);
  let input = multi ? prepareMulti(text, asTable, allowEmpty) : prepare(text, asTable);
  const answer = await run(code, text, input, details);
  // Lines that only look like a table, such as an export with a heading above it.
  if (!multi && input.csv && !asTable && Array.isArray(answer) && answer.length !== input.count)
    input = plain(text);
  // A single-line JSON object with one primitive array field (e.g. labels) parsed as one entry.
  if (
    !multi &&
    input.singleObjectForm &&
    Array.isArray(answer) &&
    answer.length === 1 &&
    input.count !== 1
  )
    input = { forms: [input.singleObjectForm] };
  const { rows } = validate(answer, input, allowEmpty);
  const forms = [...input.forms, ...(!rows.length && input.unproven ? [input.unproven] : [])];
  const common =
    input.partCommon ??
    [...(input.times ?? [])].flatMap(([form, n]) =>
      rows.length && n >= rows.length ? [form] : [],
    );
  if (previous) {
    const seen = new Set(known);
    const has = new Set(forms);
    const ndjsonOk: { single?: boolean; multi: Map<number, boolean> } = { multi: new Map() };
    if (
      forms.some((form) => !formAllowed(form, input, seen, previous, ndjsonOk)) ||
      (rows.length && previous.common?.some((form) => !has.has(form)))
    )
      throw new Error("Input structure changed");
    if (rows.length && rows.length * 2 <= previous.rows.length)
      throw new Error("The list shrank by half or more");
    if (isMoved(previous.rows, rows)) throw new Error("Entries moved to other ids");
  }
  return { rows, forms, common };
}
