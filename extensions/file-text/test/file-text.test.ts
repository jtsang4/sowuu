import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as zlib from "node:zlib";
import { afterEach, expect, test } from "vite-plus/test";
import { Extension } from "../../../packages/core/src/extensions/extension.ts";
import { readPackage } from "../../../packages/core/src/extensions/manifest.ts";
import type { HostApi } from "../../../packages/core/src/extensions/protocol.ts";

const EXT_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const clean: string[] = [];
const running: Extension[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map((ext) => ext.stop()));
  for (const dir of clean.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const silentHost: HostApi = {
  log: () => {},
  notify: () => {},
  localDir: () => "",
  secret: () => undefined,
  setting: () => undefined,
  list: () => [],
  read: () => null,
  search: () => [],
  changesSince: () => ({
    changes: [],
    collected: [],
    rest: [],
    same: 0,
    mark: "",
    since: "",
  }),
};

function startExtension(): { ext: Extension; dir: string } {
  const dir = fs.mkdtempSync(join(tmpdir(), "sowuu-file-text-"));
  clean.push(dir);
  const ext = new Extension({
    package: readPackage(EXT_DIR),
    dir: EXT_DIR,
    buildDir: join(dir, "build"),
    device: { id: "dev-ft", name: "Test", slug: "test" },
    host: silentHost,
  });
  running.push(ext);
  return { ext, dir };
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeZip(entries: [string, string | Buffer][]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const raw = typeof content === "string" ? Buffer.from(content, "utf8") : content;
    const comp = zlib.deflateRawSync(raw);
    const crc = crc32(raw);

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    locals.push(lh, nameBuf, comp);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

function makeTextPdf(pages: string[], extraCatalog = ""): Buffer {
  const objs: string[] = [];
  const kids: string[] = [];
  // 1: Catalog, 2: Pages, 3: Font
  objs.push(`1 0 obj << /Type /Catalog /Pages 2 0 R ${extraCatalog} >> endobj`);
  objs.push(""); // placeholder for Pages
  objs.push("3 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj");
  let next = 4;
  for (const text of pages) {
    const pageId = next++;
    const streamId = next++;
    kids.push(`${pageId} 0 R`);
    objs.push(
      `${pageId} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${streamId} 0 R >> endobj`,
    );
    const escaped = text.replace(/([()\\])/g, "\\$1");
    const stream = text ? `BT /F1 12 Tf 50 750 Td (${escaped}) Tj ET` : "";
    objs.push(
      `${streamId} 0 obj << /Length ${Buffer.byteLength(stream)} >> stream\n${stream}\nendstream endobj`,
    );
  }
  objs[1] = `2 0 obj << /Type /Pages /Kids [${kids.join(" ")}] /Count ${kids.length} >> endobj`;
  return assemblePdf(objs);
}

function makeUnicodeChinesePdf(): Buffer {
  // Real Type0/Identity-H PDF with a /ToUnicode CMap (what Word, Chrome, and macOS Print emit for CJK).
  const text = "发票28600元";
  const codes = [...text].map((ch) => ch.codePointAt(0)!);
  const bfchar = codes
    .map(
      (cp, i) => `<${(i + 1).toString(16).padStart(4, "0")}> <${cp.toString(16).padStart(4, "0")}>`,
    )
    .join("\n");
  const cmap = [
    "/CIDInit /ProcSet findresource begin",
    "12 dict begin begincmap",
    "/CMapName /Test-UCS2 def /CMapType 2 def",
    "1 begincodespacerange <0001> <FFFF> endcodespacerange",
    `${codes.length} beginbfchar`,
    bfchar,
    "endbfchar endcmap CMapName currentdict /CMap defineresource pop end end",
  ].join("\n");
  const hex = codes.map((_, i) => (i + 1).toString(16).padStart(4, "0")).join("");
  const stream = `BT /F1 12 Tf 50 750 Td <${hex}> Tj ET`;
  return assemblePdf([
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 7 0 R >> endobj",
    "4 0 obj << /Type /Font /Subtype /Type0 /BaseFont /TestCJK /Encoding /Identity-H /DescendantFonts [5 0 R] /ToUnicode 6 0 R >> endobj",
    "5 0 obj << /Type /Font /Subtype /CIDFontType2 /BaseFont /TestCJK /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> >> endobj",
    `6 0 obj << /Length ${cmap.length} >> stream\n${cmap}\nendstream endobj`,
    `7 0 obj << /Length ${stream.length} >> stream\n${stream}\nendstream endobj`,
  ]);
}

/** What apps for scanning make: a picture, and their own name below it as text. */
function makeStampedScan(text: string): Buffer {
  const { w, h, raw } = drawText(text);
  // Without the byte for the filter that begins each row of a PNG.
  const rows = Array.from({ length: h }, (_, y) =>
    raw.subarray(y * (1 + w * 3) + 1, (y + 1) * (1 + w * 3)),
  );
  const hex = zlib.deflateSync(Buffer.concat(rows)).toString("hex") + ">";
  const stream = `q 400 0 0 ${Math.round((400 * h) / w)} 60 500 cm /P Do Q BT /F1 8 Tf 200 20 Td (Scanned with PaperCam) Tj ET`;
  return assemblePdf([
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> /XObject << /P 6 0 R >> >> /Contents 5 0 R >> endobj",
    "4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj",
    `5 0 obj << /Length ${stream.length} >> stream\n${stream}\nendstream endobj`,
    `6 0 obj << /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter [/ASCIIHexDecode /FlateDecode] /Length ${hex.length} >> stream\n${hex}\nendstream endobj`,
  ]);
}

function assemblePdf(objs: string[], trailerExtra = ""): Buffer {
  const parts: Buffer[] = [Buffer.from("%PDF-1.4\n")];
  const offsets: number[] = [0];
  let len = parts[0]!.length;
  for (const obj of objs) {
    offsets.push(len);
    const b = Buffer.from(obj + "\n");
    parts.push(b);
    len += b.length;
  }
  const xref = len;
  const rows = ["xref", `0 ${offsets.length}`, "0000000000 65535 f "];
  for (const off of offsets.slice(1)) rows.push(`${String(off).padStart(10, "0")} 00000 n `);
  rows.push(
    `trailer << /Size ${offsets.length} /Root 1 0 R ${trailerExtra} >>`,
    "startxref",
    String(xref),
    "%%EOF\n",
  );
  parts.push(Buffer.from(rows.join("\n")));
  return Buffer.concat(parts);
}

/** Minimal crisp 5x7 uppercase/digit picture so macOS Vision OCR is verified without binary fixtures. */
function drawText(text: string): { w: number; h: number; raw: Buffer } {
  const font: Record<string, string[]> = {
    "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
    "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
    "2": ["01110", "10001", "00001", "00110", "01000", "10000", "11111"],
    "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
    "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
    "9": ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
    "-": ["00000", "00000", "00000", "11111", "00000", "00000", "00000"],
    " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
    P: ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
    I: ["01110", "00100", "00100", "00100", "00100", "00100", "01110"],
    N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
  };
  const scale = 6;
  const pad = 28;
  const w = pad * 2 + text.length * 6 * scale;
  const h = pad * 2 + 7 * scale;
  const raw = Buffer.alloc(h * (1 + w * 3));
  for (let y = 0; y < h; y++) {
    raw[y * (1 + w * 3)] = 0;
    raw.fill(255, y * (1 + w * 3) + 1, (y + 1) * (1 + w * 3));
  }
  for (let ci = 0; ci < text.length; ci++) {
    const glyph = font[text[ci]!] ?? font[" "]!;
    for (let gy = 0; gy < 7; gy++) {
      for (let gx = 0; gx < 5; gx++) {
        if (glyph[gy]![gx] !== "1") continue;
        for (let sy = 0; sy < scale; sy++) {
          for (let sx = 0; sx < scale; sx++) {
            const x = pad + (ci * 6 + gx) * scale + sx;
            const y = pad + gy * scale + sy;
            const pos = y * (1 + w * 3) + 1 + x * 3;
            raw[pos] = raw[pos + 1] = raw[pos + 2] = 15;
          }
        }
      }
    }
  }
  return { w, h, raw };
}

function pngChunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 4, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

function makeTextPng(text: string, mode: "opaque" | "clear" | "white" = "opaque"): Buffer {
  const { w, h, raw } = drawText(text);
  const line = 1 + w * 3;
  // As exported pages have it: black everywhere and only the letters are opaque (or white letters on clear).
  const letters = Buffer.alloc(h * (1 + w * 4));
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const at = y * (1 + w * 4) + 1 + x * 4;
      const alpha = 255 - raw[y * line + 1 + x * 3]!;
      if (mode === "white" && alpha) letters.fill(255, at, at + 3);
      letters[at + 3] = alpha;
    }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = mode === "opaque" ? 2 : 6; // RGB or RGBA
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    // Not compressed: files below 1 KB count as icons.
    pngChunk("IDAT", zlib.deflateSync(mode === "opaque" ? raw : letters, { level: 0 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/** A huge transparent PNG that compresses small on disk but needs > 1.5 GB if decoded whole. */
async function makeVastClearPng(w: number, h: number): Promise<Buffer> {
  const row = Buffer.alloc(1 + w * 4);
  const def = zlib.createDeflate({ level: 1 });
  const chunks: Buffer[] = [];
  def.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<void>((resolve, reject) => {
    def.once("end", resolve);
    def.once("error", reject);
  });
  for (let y = 0; y < h; y++) {
    if (!def.write(row)) await new Promise<void>((resolve) => def.once("drain", resolve));
  }
  def.end();
  await done;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", Buffer.concat(chunks)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

test("extracts .docx, .odt, and .xlsx, and rejects encrypted, corrupt, and ZIP-bomb office files", async () => {
  const { ext, dir } = startExtension();
  const offers = await ext.describe();
  expect(offers.extractors.map((e) => e.id)).toEqual(["office", "pdf", "image"]);

  const docx = join(dir, "minutes.docx");
  fs.writeFileSync(
    docx,
    makeZip([
      [
        "word/document.xml",
        `<w:document><w:body><w:p><w:r><w:t>Annual fee &amp; code: &#x20AC;210, PIN 4917</w:t></w:r></w:p></w:body></w:document>`,
      ],
    ]),
  );
  expect(
    await ext.extract({
      extractor: "office",
      path: docx,
      name: "minutes.docx",
      size: fs.statSync(docx).size,
    }),
  ).toEqual({
    status: "ok",
    pages: [{ page: 1, method: "text", text: "Annual fee & code: €210, PIN 4917" }],
  });

  const odt = join(dir, "bylaws.odt");
  fs.writeFileSync(
    odt,
    makeZip([
      [
        "content.xml",
        `<office:document-content><office:body><office:text><text:h>Satzung</text:h><text:p>Quorum 25%</text:p></office:text></office:body></office:document-content>`,
      ],
    ]),
  );
  expect(
    await ext.extract({
      extractor: "office",
      path: odt,
      name: "bylaws.odt",
      size: fs.statSync(odt).size,
    }),
  ).toEqual({
    status: "ok",
    pages: [{ page: 1, method: "text", text: "Satzung\nQuorum 25%" }],
  });

  const xlsx = join(dir, "budget.xlsx");
  fs.writeFileSync(
    xlsx,
    makeZip([
      [
        "xl/workbook.xml",
        `<workbook><sheets><sheet name="Summary" r:id="a"/><sheet name="Log" r:id="b"/></sheets></workbook>`,
      ],
      [
        "xl/_rels/workbook.xml.rels",
        `<Relationships><Relationship Id="a" Target="worksheets/sheet1.xml"/><Relationship Id="b" Target="worksheets/sheet2.xml"/></Relationships>`,
      ],
      ["xl/sharedStrings.xml", `<sst><si><t>Roof Reserve</t></si><si><t>Paid</t></si></sst>`],
      [
        "xl/worksheets/sheet1.xml",
        `<worksheet><sheetData><row><c t="s"><v>0</v></c><c><v>6420</v></c></row></sheetData></worksheet>`,
      ],
      [
        "xl/worksheets/sheet2.xml",
        `<worksheet><sheetData><row><c t="s"><v>1</v></c><c t="inlineStr"><is><t>Mar 2026</t></is></c></row></sheetData></worksheet>`,
      ],
    ]),
  );
  expect(
    await ext.extract({
      extractor: "office",
      path: xlsx,
      name: "budget.xlsx",
      size: fs.statSync(xlsx).size,
    }),
  ).toEqual({
    status: "ok",
    pages: [
      { page: 1, label: "Summary", method: "text", text: "Roof Reserve | 6420" },
      { page: 2, label: "Log", method: "text", text: "Paid | Mar 2026" },
    ],
  });

  const encrypted = join(dir, "locked.docx");
  fs.writeFileSync(encrypted, Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]));
  expect(
    await ext.extract({ extractor: "office", path: encrypted, name: "locked.docx", size: 8 }),
  ).toMatchObject({ status: "password-protected" });

  const corrupt = join(dir, "broken.docx");
  fs.writeFileSync(corrupt, "not a zip");
  expect(
    await ext.extract({ extractor: "office", path: corrupt, name: "broken.docx", size: 9 }),
  ).toMatchObject({ status: "unreadable" });

  const bomb = join(dir, "bomb.docx");
  fs.writeFileSync(
    bomb,
    makeZip([["word/document.xml", `<w:p><w:t>${"A".repeat(26 * 1024 * 1024)}</w:t></w:p>`]]),
  );
  expect(
    await ext.extract({
      extractor: "office",
      path: bomb,
      name: "bomb.docx",
      size: fs.statSync(bomb).size,
    }),
  ).toMatchObject({ status: "too-large" });
});

test("extracts Latin and offline CJK CMap PDFs, and handles encrypted, corrupt, and OCR-less PDFs", async () => {
  const { ext, dir } = startExtension();
  await ext.describe();

  const pdf = join(dir, "warranty.pdf");
  fs.writeFileSync(pdf, makeTextPdf(["Serial Number: 9941-B7", "Warranty ends 2027-06-30"]));
  expect(
    await ext.extract({
      extractor: "pdf",
      path: pdf,
      name: "warranty.pdf",
      size: fs.statSync(pdf).size,
    }),
  ).toEqual({
    status: "ok",
    pages: [
      { page: 1, method: "text", text: "Serial Number: 9941-B7" },
      { page: 2, method: "text", text: "Warranty ends 2027-06-30" },
    ],
  });

  const cjk = join(dir, "fapiao.pdf");
  fs.writeFileSync(cjk, makeUnicodeChinesePdf());
  const cjkRes = await ext.extract({
    extractor: "pdf",
    path: cjk,
    name: "fapiao.pdf",
    size: fs.statSync(cjk).size,
  });
  expect(cjkRes.status).toBe("ok");
  if (cjkRes.status === "ok") {
    expect(cjkRes.pages[0]?.method).toBe("text");
    expect(cjkRes.pages[0]?.text).toContain("发票");
    expect(cjkRes.pages[0]?.text).toContain("28600");
  }

  const corrupt = join(dir, "bad.pdf");
  fs.writeFileSync(corrupt, "%PDF-1.7\nGARBAGE");
  expect(
    await ext.extract({ extractor: "pdf", path: corrupt, name: "bad.pdf", size: 16 }),
  ).toMatchObject({ status: "unreadable" });

  // Encrypted PDF dictionary triggers PasswordException in unpdf.
  const enc = join(dir, "locked.pdf");
  const encObjs = [
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
    "2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj",
    "3 0 obj << /Filter /Standard /V 1 /R 2 /O <0000000000000000000000000000000000000000000000000000000000000000> /U <0000000000000000000000000000000000000000000000000000000000000000> /P -4 >> endobj",
  ];
  fs.writeFileSync(enc, assemblePdf(encObjs, "/Encrypt 3 0 R /ID [<01> <01>]"));
  expect(
    await ext.extract({
      extractor: "pdf",
      path: enc,
      name: "locked.pdf",
      size: fs.statSync(enc).size,
    }),
  ).toMatchObject({ status: "password-protected" });

  // Without OCR, an image-only (empty text) PDF and an image report unavailable explicitly.
  const prev = process.env.SOWUU_DISABLE_OCR;
  process.env.SOWUU_DISABLE_OCR = "1";
  try {
    const noOcr = startExtension();
    const noOcrOffers = await noOcr.ext.describe();
    expect(noOcrOffers.extractors.find((e) => e.id === "image")?.methods).toEqual([]);
    expect(noOcrOffers.extractors.find((e) => e.id === "pdf")?.methods).toEqual(["text"]);

    const blankPdf = join(noOcr.dir, "scan.pdf");
    fs.writeFileSync(blankPdf, makeTextPdf([""]));
    expect(
      await noOcr.ext.extract({
        extractor: "pdf",
        path: blankPdf,
        name: "scan.pdf",
        size: fs.statSync(blankPdf).size,
      }),
    ).toMatchObject({ status: "unavailable" });

    const img = join(noOcr.dir, "photo.png");
    fs.writeFileSync(img, makeTextPng("PIN 4917"));
    expect(
      await noOcr.ext.extract({
        extractor: "image",
        path: img,
        name: "photo.png",
        size: fs.statSync(img).size,
      }),
    ).toMatchObject({ status: "unavailable" });

    const icon = join(noOcr.dir, "icon.png");
    fs.writeFileSync(icon, Buffer.alloc(128));
    expect(
      await noOcr.ext.extract({ extractor: "image", path: icon, name: "icon.png", size: 128 }),
    ).toEqual({ status: "empty" });
  } finally {
    if (prev === undefined) delete process.env.SOWUU_DISABLE_OCR;
    else process.env.SOWUU_DISABLE_OCR = prev;
  }
});

test.runIf(process.platform === "darwin")(
  "recognises text from a picture via macOS Vision in the network-free worker",
  async () => {
    const { ext, dir } = startExtension();
    const offers = await ext.describe();
    const imgExt = offers.extractors.find((e) => e.id === "image");
    if (!imgExt?.methods.includes("recognised")) return;

    for (const mode of ["opaque", "clear", "white"] as const) {
      const png = join(dir, "pin.png");
      fs.writeFileSync(png, makeTextPng("PIN 4917", mode));
      const res = await ext.extract({
        extractor: "image",
        path: png,
        name: "pin.png",
        size: fs.statSync(png).size,
      });
      expect(res).toMatchObject({
        status: "ok",
        pages: [{ method: "recognised", text: expect.stringContaining("4917") }],
      });
    }
  },
);

/** Writes the file and reads it, in the process that files from strangers get. */
function startReading() {
  const { ext, dir } = startExtension();
  return async (name: string, content: Buffer) => {
    const path = join(dir, name);
    fs.writeFileSync(path, content);
    const end = name.slice(name.lastIndexOf("."));
    const extractor = end === ".pdf" ? "pdf" : /^\.(png|jpg)$/.test(end) ? "image" : "office";
    return ext.extract({ extractor, path, name, size: content.length }, { timeout: 60_000 });
  };
}
const word = (body: string) =>
  makeZip([["word/document.xml", `<w:document><w:body>${body}</w:body></w:document>`]]);
const sheet = (rows: string, more: [string, string][] = []) =>
  makeZip([
    ["xl/workbook.xml", `<workbook><sheets><sheet name="Fees" r:id="a"/></sheets></workbook>`],
    [
      "xl/_rels/workbook.xml.rels",
      `<Relationships><Relationship Id="a" Target="worksheets/sheet1.xml"/></Relationships>`,
    ],
    ["xl/worksheets/sheet1.xml", `<worksheet><sheetData>${rows}</sheetData></worksheet>`],
    ...more,
  ]);

test("numbers in documents stay what a reader of the document sees", async () => {
  const read = startReading();
  const textOf = async (name: string, content: Buffer) => {
    const result = await read(name, content);
    return result.status === "ok" ? result.pages.map(({ text }) => text) : result;
  };
  // 500 was replaced by 700, and Word keeps both.
  expect(
    await textOf(
      "tracked.docx",
      word(
        "<w:p><w:r><w:t>EUR </w:t></w:r><w:del><w:r><w:delText>500</w:delText></w:r></w:del><w:ins><w:r><w:t>700</w:t></w:r></w:ins></w:p>",
      ),
    ),
  ).toEqual(["EUR 700"]);
  expect(
    await textOf(
      "lines.docx",
      word(
        "<w:p><w:r><w:instrText>PAGEREF _Toc12</w:instrText><w:t>EUR 120</w:t><w:br/><w:t>3 payments, no. 7</w:t><w:noBreakHyphen/><w:t>41</w:t></w:r></w:p>",
      ),
    ),
  ).toEqual(["EUR 120\n3 payments, no. 7-41"]);
  expect(
    await textOf(
      "fees.odt",
      makeZip([
        [
          "content.xml",
          `<office:text><text:tracked-changes><text:p>Fee 180</text:p></text:tracked-changes><text:p>Fee 210<text:note><text:note-citation>1</text:note-citation><text:note-body><text:p>a year</text:p></text:note-body></text:note></text:p><text:p>2<text:line-break/>5</text:p></office:text>`,
        ],
      ]),
    ),
  ).toEqual(["Fee 210 a year\n2\n5"]);

  // An amount stays below its heading, and a day is not 46357.
  const cell = (at: string, text: string) =>
    `<c r="${at}" t="inlineStr"><is><t>${text}</t></is></c>`;
  const styles = `<styleSheet><numFmts><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/></numFmts><cellStyleXfs><xf numFmtId="14"/></cellStyleXfs><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="20"/></cellXfs></styleSheet>`;
  expect(
    await textOf(
      "gaps.xlsx",
      sheet(
        `<row r="1">${cell("A1", "Name")}${cell("B1", "Paid")}${cell("C1", "Owed")}</row><row r="2"/><row r="3">${cell("A3", "Ines")}<c r="B3"/><c r="C3" s="0"><v>300</v></c><c r="D3" s="1"><v>46357</v></c><c r="E3" s="2"><v>0.395833333</v></c></row>`,
        [["xl/styles.xml", styles]],
      ),
    ),
  ).toEqual(["Name | Paid | Owed\nInes |  | 300 | 2026-12-01 | 09:30"]);

  // Somebody moved the newer sheet to the front.
  const moved = await read(
    "moved.xlsx",
    makeZip([
      [
        "xl/workbook.xml",
        `<x:workbook><x:sheets><x:sheet name="2027" r:id="b"/><x:sheet name="2026" r:id="a"/></x:sheets></x:workbook>`,
      ],
      [
        "xl/_rels/workbook.xml.rels",
        `<Relationships><Relationship Id="a" Target="worksheets/sheet1.xml"/><Relationship Id="b" Target="/xl/worksheets/sheet2.xml"/></Relationships>`,
      ],
      [
        "xl/worksheets/sheet1.xml",
        `<x:worksheet><x:row><x:c><x:v>1</x:v></x:c></x:row></x:worksheet>`,
      ],
      [
        "xl/worksheets/sheet2.xml",
        `<x:worksheet><x:row><x:c><x:v>2</x:v></x:c></x:row></x:worksheet>`,
      ],
    ]),
  );
  expect(moved).toMatchObject({
    pages: [
      { label: "2027", text: "2" },
      { label: "2026", text: "1" },
    ],
  });

  // A number in two pieces, as after a change of the font.
  const pieces = makeTextPdf(["DOSE"]).toString("latin1").replace("(DOSE) Tj", "(47) Tj (,5) Tj");
  expect(await textOf("pieces.pdf", Buffer.from(pieces, "latin1"))).toEqual(["47,5"]);
});

test("files that want to keep a computer busy end soon, and the next one is read", async () => {
  const read = startReading();
  const first = Date.now();
  expect(await read("open.docx", makeZip([["word/document.xml", "<".repeat(10_000_000)]]))).toEqual(
    { status: "empty" },
  );
  expect(
    await read("deep.docx", makeZip([["word/document.xml", "<a>".repeat(1_000_000)]])),
  ).toMatchObject({ status: "unreadable" });
  const rows = Array.from({ length: 1_000_000 }, (_, i) => `<row r="${i + 1}"/>`).join("");
  expect(await read("rows.xlsx", sheet(rows))).toEqual({ status: "empty" });
  expect(await read("entities.docx", word("<w:p><w:t>&a;</w:t></w:p>"))).toMatchObject({
    status: "ok",
  });
  // It claims to have 10 bytes.
  const lies = makeZip([["word/document.xml", "A".repeat(30_000_000)]]);
  lies.writeUInt32LE(10, lies.lastIndexOf(Buffer.from("PK\x01\x02")) + 24);
  expect(await read("lies.docx", lies)).toMatchObject({ status: "too-large" });
  expect(Date.now() - first).toBeLessThan(45_000);
  expect(await read("good.docx", word("<w:p><w:t>fine</w:t></w:p>"))).toMatchObject({
    pages: [{ text: "fine" }],
  });
}, 90_000);

test.runIf(process.platform === "darwin" && process.env.SOWUU_DISABLE_OCR !== "1")(
  "a scan with a stamp, a page of any size and a broken picture",
  async () => {
    const read = startReading();
    const { ext } = startExtension();
    const image = (await ext.describe()).extractors.find((e) => e.id === "image");
    if (!image?.methods.length) return;
    expect(await read("stamped.pdf", makeStampedScan("PIN 4917"))).toMatchObject({
      pages: [{ method: "recognised", text: expect.stringContaining("4917") as string }],
    });
    // As a picture, this page would need gigabytes.
    const vast = makeTextPdf([""]).toString("latin1").replace("595 842", "200000 200000");
    expect(await read("vast.pdf", Buffer.from(vast, "latin1"))).toEqual({ status: "empty" });
    // So would a huge transparent PNG if decoded whole before scaling.
    expect(await read("vast.png", await makeVastClearPng(20_000, 20_000))).toEqual({
      status: "empty",
    });
    const broken = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(4000, 7)]);
    expect(await read("broken.jpg", broken)).toMatchObject({ status: "unreadable" });
  },
  90_000,
);
