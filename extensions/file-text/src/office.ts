import * as fs from "node:fs";
import { extname } from "node:path";
import * as zlib from "node:zlib";
import type { ExtractedPage, ExtractionResult } from "@sowuu/sdk";

export const MAX_FILE = 50 * 1024 * 1024;
const MAX_ZIP_OUT = 25 * 1024 * 1024;
export const MAX_TEXT = 500_000;

class TooLargeError extends Error {}

export function capPages(pages: ExtractedPage[], truncated = false): ExtractionResult {
  let chars = 0;
  const out: ExtractedPage[] = [];
  for (const page of pages) {
    if (!page.text.trim()) continue;
    if (chars >= MAX_TEXT) {
      truncated = true;
      break;
    }
    const left = MAX_TEXT - chars;
    if (page.text.length > left) {
      out.push({ ...page, text: page.text.slice(0, left) });
      truncated = true;
      break;
    }
    chars += page.text.length;
    out.push(page);
  }
  return out.length === 0
    ? { status: "empty" }
    : { status: "ok", pages: out, ...(truncated && { truncated: true }) };
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decodeEntities = (text: string) =>
  text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, ent: string) => {
    const low = ent.toLowerCase();
    if (low in ENTITIES) return ENTITIES[low]!;
    const code = low.startsWith("#x") ? parseInt(low.slice(2), 16) : parseInt(low.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
  });

function readZip(buf: Buffer, wanted: (name: string) => boolean): Map<string, string> {
  let eocd = -1;
  for (let i = Math.max(0, buf.length - 65557); i <= buf.length - 22; i++) {
    if (buf.readUInt32LE(i) === 0x06054b50) eocd = i;
  }
  if (eocd < 0) throw new Error("Not a valid ZIP archive");
  const total = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  if (off + buf.readUInt32LE(eocd + 12) > buf.length) throw new Error("Corrupt ZIP directory");

  const entries = new Map<string, string>();
  let outBytes = 0;
  for (let i = 0; i < total && off + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) break;
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const uncompSize = buf.readUInt32LE(off + 24);
    const nameLen = buf.readUInt16LE(off + 28);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.subarray(off + 46, off + 46 + nameLen).toString("utf8");
    off += 46 + nameLen + buf.readUInt16LE(off + 30) + buf.readUInt16LE(off + 32);
    if (!wanted(name)) continue;
    if (uncompSize > MAX_ZIP_OUT || outBytes + uncompSize > MAX_ZIP_OUT)
      throw new TooLargeError("Uncompressed XML exceeds 25 MB limit");
    if (localOff + 30 > buf.length || buf.readUInt32LE(localOff) !== 0x04034b50)
      throw new Error("Corrupt ZIP entry header");
    const start = localOff + 30 + buf.readUInt16LE(localOff + 26) + buf.readUInt16LE(localOff + 28);
    const comp = buf.subarray(start, start + compSize);
    let data: Buffer;
    if (method === 0) data = comp;
    else if (method === 8) {
      try {
        data = zlib.inflateRawSync(comp, { maxOutputLength: MAX_ZIP_OUT - outBytes });
      } catch (e) {
        if ((e as NodeJS.ErrnoException)?.code === "ERR_BUFFER_TOO_LARGE")
          throw new TooLargeError("Uncompressed XML exceeds 25 MB limit");
        throw e;
      }
    } else throw new Error(`Unsupported ZIP compression ${method}`);
    outBytes += data.length;
    if (outBytes > MAX_ZIP_OUT) throw new TooLargeError("Uncompressed XML exceeds 25 MB limit");
    entries.set(name, data.toString("utf8"));
  }
  return entries;
}

const xmlBlocks = (xml: string, blockEnd: RegExp, tabTag: RegExp) =>
  decodeEntities(
    xml
      .replace(tabTag, "\t")
      .replace(blockEnd, "\n")
      .replace(/<[^>]+>/g, ""),
  )
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");

function extractXlsx(entries: Map<string, string>): ExtractedPage[] {
  const shared = [
    ...(entries.get("xl/sharedStrings.xml") ?? "").matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g),
  ].map(([, inner = ""]) => decodeEntities(inner.replace(/<[^>]+>/g, "")));
  const names = [
    ...(entries.get("xl/workbook.xml") ?? "").matchAll(/<sheet\b[^>]*\bname="([^"]+)"/g),
  ].map(([, n = ""]) => decodeEntities(n));
  const keys = [...entries.keys()]
    .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k))
    .sort((a, b) => Number(/\d+/.exec(a)![0]) - Number(/\d+/.exec(b)![0]));
  return keys.map((key, i) => {
    const rows = [...(entries.get(key) ?? "").matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)]
      .map(([, rowXml = ""]) =>
        [...rowXml.matchAll(/<c\b([^>]*)(?:\/>|>([\s\S]*?)<\/c>)/g)]
          .map(([, attrs = "", body = ""]) => {
            const type = /\bt="([^"]+)"/.exec(attrs)?.[1] ?? "";
            const val =
              type === "inlineStr"
                ? decodeEntities(body.replace(/<[^>]+>/g, ""))
                : decodeEntities(/<v[^>]*>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? "");
            return (type === "s" ? (shared[Number(val)] ?? "") : val).trim();
          })
          .filter(Boolean)
          .join(" | "),
      )
      .filter(Boolean)
      .join("\n");
    return {
      page: i + 1,
      label: names[i] || `Sheet ${i + 1}`,
      method: "text" as const,
      text: rows,
    };
  });
}

export function extractOffice(filePath: string, name: string, size: number): ExtractionResult {
  if (size > MAX_FILE) return { status: "too-large", reason: "File exceeds 50 MB limit" };
  let buf: Buffer;
  try {
    buf = fs.readFileSync(filePath);
  } catch (error) {
    return { status: "unreadable", reason: (error as Error).message };
  }
  if (buf.length >= 4 && buf.readUInt32BE(0) === 0xd0cf11e0)
    return { status: "password-protected", reason: "Document is password-protected" };
  const ext = extname(name).toLowerCase();
  try {
    if (ext === ".docx") {
      const entries = readZip(buf, (n) => /^word\/(document|header\d*|footer\d*)\.xml$/.test(n));
      if (!entries.has("word/document.xml"))
        return { status: "unreadable", reason: "Missing word/document.xml" };
      const order = [
        ...[...entries.keys()].filter((k) => k.startsWith("word/header")).sort(),
        "word/document.xml",
        ...[...entries.keys()].filter((k) => k.startsWith("word/footer")).sort(),
      ];
      const text = order
        .map((k) => xmlBlocks(entries.get(k)!, /<\/w:(?:p|tr)>/g, /<w:(?:tc|tab)\b[^>]*\/?>/g))
        .filter(Boolean)
        .join("\n");
      return capPages([{ page: 1, method: "text", text }]);
    }
    if (ext === ".odt") {
      const xml = readZip(buf, (n) => n === "content.xml").get("content.xml");
      if (!xml) return { status: "unreadable", reason: "Missing content.xml" };
      const text = xmlBlocks(
        xml,
        /<\/(?:text:p|text:h|table:table-row)>/g,
        /<(?:text:tab|table:table-cell)\b[^>]*\/?>/g,
      );
      return capPages([{ page: 1, method: "text", text }]);
    }
    if (ext === ".xlsx") {
      const entries = readZip(
        buf,
        (n) =>
          n === "xl/workbook.xml" ||
          n === "xl/sharedStrings.xml" ||
          /^xl\/worksheets\/sheet\d+\.xml$/.test(n),
      );
      return capPages(extractXlsx(entries));
    }
    return { status: "unreadable", reason: `Unsupported office format ${ext}` };
  } catch (error) {
    if (error instanceof TooLargeError) return { status: "too-large", reason: error.message };
    return { status: "unreadable", reason: (error as Error).message };
  }
}
