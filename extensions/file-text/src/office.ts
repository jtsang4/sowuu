import * as fs from "node:fs";
import { extname } from "node:path";
import * as zlib from "node:zlib";
import type { ExtractedPage, ExtractionResult } from "@sowuu/sdk";

export const MAX_FILE = 50 * 1024 * 1024;
const MAX_ZIP = 25 * 1024 * 1024;
const MAX_TEXT = 500_000;
const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

class TooLargeError extends Error {}

export function capPages(pages: ExtractedPage[], truncated = false): ExtractionResult {
  let chars = 0;
  const out: ExtractedPage[] = [];
  for (const page of pages) {
    if (!page.text.trim()) continue;
    const left = MAX_TEXT - chars;
    if (left <= 0) {
      truncated = true;
      break;
    }
    const cut = page.text.length > left;
    out.push(cut ? { ...page, text: page.text.slice(0, left) } : page);
    chars += page.text.length;
    if ((truncated ||= cut)) break;
  }
  return out.length
    ? { status: "ok", pages: out, ...(truncated && { truncated: true }) }
    : { status: "empty" };
}

const decodeXml = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e: string) => {
    const low = e.toLowerCase();
    if (low in ENT) return ENT[low]!;
    const n = low.startsWith("#x") ? parseInt(low.slice(2), 16) : parseInt(low.slice(1), 10);
    return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
  });

function readZip(buf: Buffer, wanted: (name: string) => boolean): Map<string, string> {
  const u16 = (o: number) => buf.readUInt16LE(o);
  const u32 = (o: number) => buf.readUInt32LE(o);
  const tooBig = () => new TooLargeError("Uncompressed XML exceeds 25 MB");
  let eocd = -1;
  for (let i = Math.max(0, buf.length - 65557); i <= buf.length - 22; i++)
    if (u32(i) === 0x06054b50) eocd = i;
  if (eocd < 0) throw new Error("Not a valid ZIP archive");
  let off = u32(eocd + 16);
  if (off + u32(eocd + 12) > buf.length) throw new Error("Corrupt ZIP directory");
  const out = new Map<string, string>();
  let totalOut = 0;
  for (let i = 0, n = u16(eocd + 10); i < n && off + 46 <= buf.length; i++) {
    if (u32(off) !== 0x02014b50) break;
    const method = u16(off + 10),
      comp = u32(off + 20),
      uncomp = u32(off + 24),
      nLen = u16(off + 28),
      lOff = u32(off + 42);
    const name = buf.subarray(off + 46, off + 46 + nLen).toString("utf8");
    off += 46 + nLen + u16(off + 30) + u16(off + 32);
    if (!wanted(name)) continue;
    if (uncomp > MAX_ZIP || totalOut + uncomp > MAX_ZIP) throw tooBig();
    if (lOff + 30 > buf.length || u32(lOff) !== 0x04034b50) throw new Error("Corrupt ZIP entry");
    const pos = lOff + 30 + u16(lOff + 26) + u16(lOff + 28);
    const raw = buf.subarray(pos, pos + comp);
    let data: Buffer;
    if (method === 0) data = raw;
    else if (method === 8) {
      try {
        data = zlib.inflateRawSync(raw, { maxOutputLength: MAX_ZIP - totalOut });
      } catch (e) {
        if ((e as NodeJS.ErrnoException)?.code === "ERR_BUFFER_TOO_LARGE") throw tooBig();
        throw e;
      }
    } else throw new Error(`Unsupported ZIP compression ${method}`);
    if ((totalOut += data.length) > MAX_ZIP) throw tooBig();
    out.set(name, data.toString("utf8"));
  }
  return out;
}

const xmlText = (xml: string, end: RegExp, tab: RegExp) =>
  decodeXml(
    xml
      .replace(tab, "\t")
      .replace(end, "\n")
      .replace(/<[^>]+>/g, ""),
  )
    .split("\n")
    .map((l) => l.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");

function extractXlsx(entries: Map<string, string>): ExtractedPage[] {
  const shared = [
    ...(entries.get("xl/sharedStrings.xml") ?? "").matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g),
  ].map(([, s = ""]) => decodeXml(s.replace(/<[^>]+>/g, "")));
  const names = [
    ...(entries.get("xl/workbook.xml") ?? "").matchAll(/<sheet\b[^>]*\bname="([^"]+)"/g),
  ].map(([, n = ""]) => decodeXml(n));
  return [...entries.keys()]
    .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k))
    .sort((a, b) => Number(/\d+/.exec(a)![0]) - Number(/\d+/.exec(b)![0]))
    .map((key, i) => ({
      page: i + 1,
      label: names[i] || `Sheet ${i + 1}`,
      method: "text" as const,
      text: [...(entries.get(key) ?? "").matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)]
        .map(([, row = ""]) =>
          [...row.matchAll(/<c\b([^>]*)(?:\/>|>([\s\S]*?)<\/c>)/g)]
            .map(([, a = "", b = ""]) => {
              const t = /\bt="([^"]+)"/.exec(a)?.[1] ?? "";
              const v = decodeXml(
                t === "inlineStr"
                  ? b.replace(/<[^>]+>/g, "")
                  : (/<v[^>]*>([\s\S]*?)<\/v>/.exec(b)?.[1] ?? ""),
              );
              return (t === "s" ? (shared[Number(v)] ?? "") : v).trim();
            })
            .filter(Boolean)
            .join(" | "),
        )
        .filter(Boolean)
        .join("\n"),
    }));
}

export function extractOffice(filePath: string, name: string, size: number): ExtractionResult {
  if (size > MAX_FILE) return { status: "too-large", reason: "File exceeds 50 MB limit" };
  let buf: Buffer;
  try {
    buf = fs.readFileSync(filePath);
  } catch (e) {
    return { status: "unreadable", reason: (e as Error).message };
  }
  if (buf.length >= 4 && buf.readUInt32BE(0) === 0xd0cf11e0)
    return { status: "password-protected", reason: "Document is password-protected" };
  const ext = extname(name).toLowerCase();
  try {
    if (ext === ".xlsx") {
      return capPages(
        extractXlsx(
          readZip(buf, (n) => /^xl\/(workbook|sharedStrings|worksheets\/sheet\d+)\.xml$/.test(n)),
        ),
      );
    }
    if (ext === ".docx" || ext === ".odt") {
      const isDocx = ext === ".docx";
      const main = isDocx ? "word/document.xml" : "content.xml";
      const m = readZip(buf, (n) =>
        isDocx ? /^word\/(document|header\d*|footer\d*)\.xml$/.test(n) : n === main,
      );
      if (!m.has(main)) return { status: "unreadable", reason: `Missing ${main}` };
      const k = [...m.keys()].sort();
      const order = isDocx
        ? [...k.filter((x) => x.includes("header")), main, ...k.filter((x) => x.includes("footer"))]
        : [main];
      const [end, tab] = isDocx
        ? [/<\/w:(?:p|tr)>/g, /<w:(?:tc|tab)\b[^>]*\/?>/g]
        : [/<\/(?:text:p|text:h|table:table-row)>/g, /<(?:text:tab|table:table-cell)\b[^>]*\/?>/g];
      return capPages([
        {
          page: 1,
          method: "text",
          text: order
            .map((x) => xmlText(m.get(x)!, end, tab))
            .filter(Boolean)
            .join("\n"),
        },
      ]);
    }
    return { status: "unreadable", reason: `Unsupported office format ${ext}` };
  } catch (e) {
    return {
      status: e instanceof TooLargeError ? "too-large" : "unreadable",
      reason: (e as Error).message,
    };
  }
}
