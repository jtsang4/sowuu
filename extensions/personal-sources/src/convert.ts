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
export interface Result {
  rows: Row[];
  shape: string;
  /** The same list with no rows, when the input identifies the list. */
  emptyShape?: string;
}

interface Input {
  shape: string;
  emptyShape?: string;
  count?: number;
  csv?: { header: string[]; records: string[][] };
  html?: Element[];
}
interface Element {
  tag: string;
  attrs: Record<string, string>;
  children: (string | Element)[];
}

// Compare paths, including attributes, independently of repeated cards and their order.
function page(text: string): Input {
  const paths = new Set<string>();
  let count = 0;
  function visit(nodes: ChildNode[], parent: string, depth: number): (string | Element)[] {
    if (depth > 64) throw new Error("HTML is nested too deeply");
    const out: (string | Element)[] = [];
    for (const node of nodes) {
      if (node.type === "text") out.push(node.data);
      if (node.type !== "tag" || ["script", "style", "template"].includes(node.name)) continue;
      if (++count > 15000) throw new Error("Too many HTML elements");
      const attrs = Object.fromEntries(
        Object.entries(node.attribs).filter(([key]) => !key.startsWith("on")),
      );
      const path = hash(
        JSON.stringify([parent, node.name, Object.keys(attrs).sort(), attrs.class]),
      );
      paths.add(path);
      out.push({ tag: node.name, attrs, children: visit(node.children, path, depth + 1) });
    }
    return out;
  }
  const html = visit(parseDocument(text).children, "", 0).filter(
    (v): v is Element => typeof v !== "string",
  );
  return { html, shape: hash(JSON.stringify([...paths].sort())) };
}

function table(text: string, delimiter: string): Input {
  const [header, ...records] = parse(text, {
    delimiter,
    bom: true,
    skip_empty_lines: true,
  }) as string[][];
  if (!header?.length || header.some((x) => !x.trim()) || new Set(header).size !== header.length)
    throw new Error("Expected distinct CSV column names");
  const emptyShape = hash(JSON.stringify([delimiter, header]));
  const columns = header.map((name, i) => {
    if (unit.test(name)) return [...new Set(records.map((row) => row[i]!))].sort();
    return records.some((row) => !row[i]!.trim());
  });
  return {
    csv: { header, records },
    shape: records.length ? hash(JSON.stringify([emptyShape, columns])) : emptyShape,
    emptyShape,
    count: records.length,
  };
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

function prepare(text: string): Input {
  const start = text.trimStart();
  if (start.startsWith("<")) return page(text);
  if (start.startsWith("[") || start.startsWith("{")) {
    const value = JSON.parse(start) as unknown;
    const shape = structure(value);
    if (Array.isArray(value)) return { shape, count: value.length, emptyShape: structure([]) };
    const object = value as Record<string, unknown>;
    const lists = Object.keys(object).filter((k) => Array.isArray(object[k]));
    if (lists.length !== 1) return { shape };
    const key = lists[0]!;
    return {
      shape,
      count: (object[key] as unknown[]).length,
      emptyShape: structure({ ...object, [key]: [] }),
    };
  }
  const first = start.split(/\r?\n/, 1)[0]!;
  const delimiter = first.match(/[;,\t]/)?.[0];
  return delimiter && (start.includes("\n") || /^[\w,;\t ]+$/.test(first))
    ? table(text, delimiter)
    : { shape: "text" };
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

let engine: ReturnType<typeof newQuickJSWASMModuleFromVariant> | undefined;
async function run(code: string, text: string, input: Input): Promise<unknown> {
  const module = await (engine ??= newQuickJSWASMModuleFromVariant(variant));
  const vm = module.newContext();
  try {
    vm.runtime.setMemoryLimit(32 * 1024 * 1024);
    vm.runtime.setMaxStackSize(512 * 1024);
    vm.runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + 500));
    for (const [key, value] of [
      ["sourceText", text],
      ["sourceData", JSON.stringify(input)],
    ] as const) {
      vm.newString(value).consume((handle) => vm.setProp(vm.global, key, handle));
    }
    const result = vm.evalCode(
      `"use strict"; const data = JSON.parse(sourceData);
${helpers}
${code}
;JSON.stringify(items(sourceText))`,
      "reader.js",
      { type: "global" },
    );
    if (result.error) {
      const error = result.error.consume((e) => vm.dump(e)) as { message?: string } | null;
      throw new Error(String(error?.message ?? "The reader failed").slice(0, 300));
    }
    const json = result.value.consume((v) => {
      if (vm.typeof(v) !== "string") throw new Error("items must return a list");
      return vm.getString(v);
    });
    if (json.length > 2_000_000) throw new Error("Too much text in the result");
    return JSON.parse(json) as unknown;
  } finally {
    vm.dispose();
  }
}

function validate(value: unknown, input: Input, allowEmpty: boolean): Row[] {
  if (!Array.isArray(value)) throw new Error("items must return a list");
  if (!value.length && !allowEmpty) throw new Error("Unexpected empty list");
  if (input.count !== undefined && value.length !== input.count)
    throw new Error(`Expected ${input.count} entries, received ${value.length}`);
  const keys = new Set<string>();
  return value.map((item: unknown, i) => {
    const { id, title, body, date } = (item ?? {}) as Partial<Row>;
    if (
      typeof id !== "string" ||
      !id.trim() ||
      /[\r\n]|^(undefined|null|NaN)$/.test(id) ||
      typeof title !== "string" ||
      !title.trim() ||
      /[\r\n]|\b(undefined|NaN)\b/.test(title) ||
      typeof body !== "string" ||
      !body.trim() ||
      /\b(undefined|NaN)\b/.test(body) ||
      (date !== undefined &&
        (typeof date !== "string" ||
          !/^\d{4}-\d\d-\d\d(?:T|$)/.test(date) ||
          !Number.isFinite(Date.parse(date))))
    )
      throw new Error(`Entry ${i + 1} needs a string id, title and body, and an ISO date if given`);
    if (keys.has(id)) throw new Error("Duplicate id");
    keys.add(id);
    return { id, title, body, ...(date !== undefined && { date }) };
  });
}

export async function trial(code: string, text: string, allowEmpty: boolean) {
  const result = await convert(code, text, undefined, allowEmpty);
  const again = await convert(code, text, undefined, allowEmpty);
  if (JSON.stringify(result) !== JSON.stringify(again))
    throw new Error("The same input gave different entries.");
  return result;
}

export async function convert(
  code: string,
  text: string,
  previous?: Result,
  allowEmpty = false,
  shapes: string[] = previous ? [previous.shape] : [],
): Promise<Result> {
  const input = prepare(text);
  const rows = validate(await run(code, text, input), input, allowEmpty);
  if (
    previous &&
    !shapes.includes(input.shape) &&
    !(allowEmpty && input.shape === previous.emptyShape)
  )
    throw new Error("Input structure changed");
  if (previous && rows.length && rows.length * 2 <= previous.rows.length)
    throw new Error("The list shrank by half or more");
  return { shape: input.shape, emptyShape: input.emptyShape, rows };
}
