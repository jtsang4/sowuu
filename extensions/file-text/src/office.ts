import * as fs from "node:fs";
import { basename } from "node:path";
import * as zlib from "node:zlib";
import type { ExtractedPage, ExtractionResult } from "@sowuu/sdk";
import { Parser } from "htmlparser2";

/** All parts of a document that are read, unpacked. A small file can claim anything about its size. */
const MAX_UNPACKED = 25 * 1024 * 1024;
/** Sowuu takes no more text from a file. */
const ENOUGH = 500_000;
/** The parser gets slow when more elements than in any real document are inside each other. */
const MAX_DEPTH = 1000;

class TooLarge extends Error {}

function readZip(file: Buffer, isWanted: (name: string) => boolean): Map<string, string> {
  const short = (at: number) => file.readUInt16LE(at);
  const long = (at: number) => file.readUInt32LE(at);
  // The directory is at the end, before a comment of at most 64 KB.
  const end = file.lastIndexOf(Buffer.from("PK\x05\x06"), file.length - 22);
  if (end < 0) throw new Error("No ZIP file");
  const parts = new Map<string, string>();
  let left = MAX_UNPACKED;
  let at = long(end + 16);
  for (let n = short(end + 10); n > 0 && long(at) === 0x02014b50; n--) {
    const name = file.toString("utf8", at + 46, at + 46 + short(at + 28));
    const [method, packed, start] = [short(at + 10), long(at + 20), long(at + 42)];
    at += 46 + short(at + 28) + short(at + 30) + short(at + 32);
    if (!isWanted(name)) continue;
    const from = start + 30 + short(start + 26) + short(start + 28);
    const data = file.subarray(from, from + packed);
    if (method !== 0 && method !== 8) throw new Error(`Unknown compression ${method}`);
    const content = method === 0 ? data : inflate(data, left);
    if ((left -= content.length) <= 0) throw new TooLarge();
    parts.set(name, content.toString("utf8"));
  }
  return parts;
}

function inflate(data: Buffer, maxOutputLength: number): Buffer {
  try {
    return zlib.inflateRawSync(data, { maxOutputLength });
  } catch (error) {
    throw (error as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE" ? new TooLarge() : error;
  }
}

interface Events {
  open?: (name: string, attributes: Record<string, string>) => void;
  text?: (text: string, inside: string) => void;
  close?: (name: string) => void;
  isEnough?: () => boolean;
}

/** Without the prefix of a name, which some programs give to everything in a workbook. */
const bare = (name: string) => name.slice(name.indexOf(":") + 1);

function readXml(xml: string, { open, text, close, isEnough }: Events): void {
  const inside: string[] = [];
  const parser = new Parser(
    {
      onopentag(name, attributes) {
        if (inside.push(name) > MAX_DEPTH) throw new Error("Too many elements inside each other");
        open?.(name, attributes);
        if (isEnough?.()) parser.pause();
      },
      ontext: (data) => text?.(data, inside.at(-1) ?? ""),
      onclosetag(name) {
        inside.pop();
        close?.(name);
      },
    },
    { xmlMode: true },
  );
  parser.end(xml);
}

const readBare = (xml: string, { open, text, close, isEnough }: Events) =>
  readXml(xml, {
    open: (name, attributes) => open?.(bare(name), attributes),
    text: (data, inside) => text?.(data, bare(inside)),
    close: (name) => close?.(bare(name)),
    isEnough,
  });

const LINES = new Set(
  "w:p w:tr w:br w:cr text:p text:h text:line-break table:table-row".split(" "),
);
const SPACES = new Set("w:tab w:tc text:tab text:s text:note table:table-cell".split(" "));
/** What a reader of the document does not see there: deleted and moved text, and the same again for old programs. */
const HIDDEN = new Set(
  "w:del w:moveFrom mc:Fallback text:tracked-changes text:note-citation".split(" "),
);

/** `holder`: the only element with text, if the format has one. Others then hold codes of fields. */
function readDocument(xml: string, holder?: string): string {
  let all = "";
  let hidden = 0;
  readXml(xml, {
    open(name) {
      if (HIDDEN.has(name)) hidden++;
      if (SPACES.has(name)) all += " ";
      if (name === "w:noBreakHyphen") all += "-";
    },
    text(text, inside) {
      if (!hidden && (!holder || inside === holder)) all += text;
    },
    close(name) {
      if (HIDDEN.has(name)) hidden--;
      if (LINES.has(name)) all += "\n";
    },
    isEnough: () => all.length > ENOUGH,
  });
  const lines = all.split("\n").map((line) => line.replace(/\s+/g, " ").trim());
  return lines.filter(Boolean).join("\n");
}

/** Days and times are numbers with a format. These are the built-in ones, some of them only in East Asia. */
const TIMES = /^(1[4-9]|2[0-2]|2[7-9]|3[0-6]|4[5-7]|5[0-8])$/;

/** Whether each style shows a time. */
function timeStyles(styles: string): boolean[] {
  const own = new Map<string, boolean>();
  const all: boolean[] = [];
  let isUsed = false;
  readBare(styles, {
    open(name, { numFmtId = "", formatCode = "" }) {
      if (name === "numFmt")
        own.set(numFmtId, /[dhy]/i.test(formatCode.replace(/"[^"]*"|\[[^\]]*\]|\\./g, "")));
      if (name === "cellXfs") isUsed = true;
      if (name === "xf" && isUsed) all.push(own.get(numFmtId) ?? TIMES.test(numFmtId));
    },
    close(name) {
      if (name === "cellXfs") isUsed = false;
    },
  });
  return all;
}

const columnOf = (cell: string) =>
  (/^[A-Z]{1,3}/.exec(cell)?.[0] ?? "")
    .split("")
    .reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

function readSheets(parts: Map<string, string>): ExtractedPage[] {
  const shared: string[] = [];
  let isReading = false;
  readBare(parts.get("xl/sharedStrings.xml") ?? "", {
    open(name) {
      if (name === "si") shared.push("");
      if (name === "rPh") isReading = true;
    },
    text(text, inside) {
      if (inside === "t" && !isReading) shared[shared.length - 1] += text;
    },
    // How a Japanese word is pronounced.
    close(name) {
      if (name === "rPh") isReading = false;
    },
  });
  const isTime = timeStyles(parts.get("xl/styles.xml") ?? "");
  const files = new Map<string, string>();
  readBare(parts.get("xl/_rels/workbook.xml.rels") ?? "", {
    open(_, { Id, Target }) {
      if (Id && Target) files.set(Id, basename(Target));
    },
  });
  const sheets: { name: string; xml: string }[] = [];
  let first = Date.UTC(1899, 11, 30);
  readBare(parts.get("xl/workbook.xml") ?? "", {
    open(element, { name = "", date1904, ...others }) {
      const [, id = ""] = Object.entries(others).find(([key]) => key.endsWith(":id")) ?? [];
      if (element === "workbookPr" && /^(1|true)$/.test(date1904 ?? ""))
        first = Date.UTC(1904, 0, 1);
      // Their order in the book is not that of their files.
      const xml = parts.get(`xl/worksheets/${files.get(id)}`);
      if (element === "sheet" && xml !== undefined) sheets.push({ name, xml });
    },
  });

  const valueOf = (raw: string, type = "n", style = "") => {
    if (type === "s") return shared[Number(raw)] ?? "";
    if (type !== "n" || !raw || !isTime[Number(style)]) return raw;
    const time = new Date(first + Math.round(Number(raw) * 86_400) * 1000);
    if (Number.isNaN(time.getTime())) return raw;
    const text = time.toISOString().slice(0, 16);
    return Number(raw) < 1 ? text.slice(11) : text.replace("T00:00", "");
  };
  if (!sheets.length) throw new Error("No sheets in it");
  let size = 0;
  return sheets.map(({ name, xml }, i) => {
    const rows: string[] = [];
    let row: string[] = [];
    let cell: Record<string, string> = {};
    let raw = "";
    readBare(xml, {
      open(element, attributes) {
        if (element === "row") row = [];
        if (element === "c") [cell, raw] = [attributes, ""];
      },
      text(text, inside) {
        if (inside === "v" || inside === "t") raw += text;
      },
      close(element) {
        if (element === "c") {
          const value = valueOf(raw, cell.t, cell.s).replace(/\s+/g, " ").trim();
          // Without the empty cells before it, an amount would be below another heading.
          if (value) row[Math.max(row.length, columnOf(cell.r ?? ""))] = value;
        }
        if (element !== "row" || !row.length) return;
        rows.push(Array.from(row, (value) => value ?? "").join(" | "));
        size += rows.at(-1)!.length;
      },
      isEnough: () => size > ENOUGH,
    });
    return { page: i + 1, label: name, method: "text", text: rows.join("\n") };
  });
}

const WANTED: Record<string, RegExp> = {
  ".docx": /^word\/(document|header\d*|footer\d*|footnotes)\.xml$/,
  ".odt": /^content\.xml$/,
  ".xlsx":
    /^xl\/(workbook|sharedStrings|styles|worksheets\/[^/]+|_rels\/workbook\.xml)\.(xml|rels)$/,
};

export function readOffice(path: string, end: string): ExtractionResult {
  const file = fs.readFileSync(path);
  // With a password, Office puts the document into the container of its old formats.
  if (file.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0])))
    return { status: "password-protected" };
  try {
    const parts = readZip(file, (name) => WANTED[end]!.test(name));
    if (end === ".xlsx") return { status: "ok", pages: readSheets(parts) };
    const main = end === ".docx" ? "word/document.xml" : "content.xml";
    if (!parts.has(main)) return { status: "unreadable", reason: `No ${main} in it` };
    const names = [main, ...[...parts.keys()].filter((name) => name !== main).sort()];
    const holder = end === ".docx" ? "w:t" : undefined;
    const text = names.map((name) => readDocument(parts.get(name)!, holder)).join("\n");
    return { status: "ok", pages: [{ page: 1, method: "text", text }] };
  } catch (error) {
    if (error instanceof TooLarge)
      return { status: "too-large", reason: "More than 25 MB when unpacked" };
    return { status: "unreadable", reason: (error as Error).message };
  }
}
