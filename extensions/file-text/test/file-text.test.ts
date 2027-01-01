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

/** Minimal crisp 5x7 uppercase/digit PNG builder so macOS Vision OCR is verified without binary fixtures. */
function makeTextPng(text: string): Buffer {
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
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 4, "ascii");
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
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
        `<workbook><sheets><sheet name="Summary"/><sheet name="Log"/></sheets></workbook>`,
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
    if (!imgExt?.methods.includes("ocr")) return;

    const png = join(dir, "pin.png");
    fs.writeFileSync(png, makeTextPng("PIN 4917"));
    const res = await ext.extract({
      extractor: "image",
      path: png,
      name: "pin.png",
      size: fs.statSync(png).size,
    });
    expect(res.status).toBe("ok");
    if (res.status === "ok") {
      expect(res.pages[0]?.method).toBe("ocr");
      expect(res.pages[0]?.text).toContain("4917");
    }
  },
);
