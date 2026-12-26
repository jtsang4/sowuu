/** Draws every icon file from the logo: `pnpm --filter @sowuu/desktop icons` */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { app, BrowserWindow } from "electron";
import { LOGO } from "../../../packages/ui/src/logo.ts";

const ROOT = join(import.meta.dirname, "../../..");
const BUILD = join(import.meta.dirname, "../build");
const IMAGES = join(ROOT, "docs/images");

const DEFS = `
<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1B202C"/><stop offset="1" stop-color="#06080C"/></linearGradient>
<linearGradient id="hi" gradientUnits="userSpaceOnUse" x1="80" y1="20" x2="22" y2="52"><stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#A9BBFF"/></linearGradient>
<linearGradient id="lo" gradientUnits="userSpaceOnUse" x1="78" y1="48" x2="20" y2="80"><stop offset="0" stop-color="#6E8CFF"/><stop offset="1" stop-color="#2A3DF5"/></linearGradient>
<linearGradient id="edge" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".22"/><stop offset=".4" stop-color="#fff" stop-opacity=".02"/></linearGradient>
<radialGradient id="glow" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#4C6BFF" stop-opacity=".55"/><stop offset="1" stop-color="#4C6BFF" stop-opacity="0"/></radialGradient>
<filter id="shadow" filterUnits="userSpaceOnUse" x="-13" y="-13" width="126" height="126"><feDropShadow dx="0" dy="1.46" stdDeviation="1.7" flood-color="#000" flood-opacity=".5"/></filter>`;

const mark = (top: string, bottom: string, core: string, stroke: number = LOGO.stroke) =>
  `<g fill="none" stroke-width="${stroke}"><path d="${LOGO.top}" stroke="${top}"/><path d="${LOGO.bottom}" stroke="${bottom}"/></g><circle cx="50" cy="50" r="${LOGO.core}" fill="${core}"/>`;

const svg = (viewBox: string, content: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">${content}</svg>\n`;

/** At 32 pixels and less the mark is larger and heavier, or its gaps and arms blur into each other. */
function tile(small = false): string {
  const drawn = mark("url(#hi)", "url(#lo)", "#fff", small ? 14.5 : undefined);
  return `<rect width="100" height="100" rx="22.5" fill="url(#bg)"/><circle cx="50" cy="50" r="34" fill="url(#glow)"/>${
    small ? `<g transform="translate(50 50) scale(1.15) translate(-50 -50)">${drawn}</g>` : drawn
  }<rect x=".5" y=".5" width="99" height="99" rx="22" fill="none" stroke="url(#edge)"/>`;
}

const icon = (small?: boolean) => svg("0 0 100 100", `<defs>${DEFS}</defs>${tile(small)}`);

/** Apple's grid: 824 of 1024 units, the rest is margin with a shadow of 12 units down and 28 blur. */
const MARGIN = (100 * 100) / 824;
const macIcon = (small?: boolean) =>
  svg(
    `${-MARGIN} ${-MARGIN} ${100 + 2 * MARGIN} ${100 + 2 * MARGIN}`,
    `<defs>${DEFS}</defs><g filter="url(#shadow)">${tile(small)}</g>`,
  );

interface Image {
  size: number;
  png: Buffer;
  rgba: number[];
}

async function render(window: BrowserWindow, source: string, size: number): Promise<Image> {
  const url = `data:image/svg+xml;base64,${Buffer.from(source).toString("base64")}`;
  const { png, rgba } = (await window.webContents.executeJavaScript(`(async () => {
    const image = new Image(${size}, ${size});
    image.src = ${JSON.stringify(url)};
    await image.decode();
    const canvas = new OffscreenCanvas(${size}, ${size});
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0, ${size}, ${size});
    const png = await (await canvas.convertToBlob()).arrayBuffer();
    const rgba = ${size} > 32 ? [] : [...context.getImageData(0, 0, ${size}, ${size}).data];
    return { png, rgba };
  })()`)) as { png: ArrayBuffer; rgba: number[] };
  return { size, png: Buffer.from(png), rgba };
}

/** The two smallest entries of an icns file hold packed channels. macOS misreads PNG there. */
function argb({ rgba }: Image): Buffer {
  const packed = [3, 0, 1, 2].flatMap((channel) => {
    const values = rgba.filter((_, i) => i % 4 === channel);
    const runs: number[] = [];
    for (let i = 0; i < values.length; i += 128) {
      const run = values.slice(i, i + 128);
      runs.push(run.length - 1, ...run);
    }
    return runs;
  });
  return Buffer.concat([Buffer.from("ARGB"), Buffer.from(packed)]);
}

function icns(entries: [type: string, data: Buffer][]): Buffer {
  const block = (type: string, data: Buffer) => {
    const header = Buffer.alloc(8);
    header.write(type, "latin1");
    header.writeUInt32BE(data.length + 8, 4);
    return Buffer.concat([header, data]);
  };
  return block("icns", Buffer.concat(entries.map(([type, data]) => block(type, data))));
}

function ico(images: Image[]): Buffer {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, png }, i) => {
    const at = 6 + 16 * i;
    header.writeUInt8(size % 256, at);
    header.writeUInt8(size % 256, at + 1);
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(png.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...images.map(({ png }) => png)]);
}

async function main(): Promise<void> {
  await app.whenReady();
  const window = new BrowserWindow({ show: false });
  await window.loadURL("about:blank");
  const draw = (source: (small?: boolean) => string) => (size: number) =>
    render(window, source(size <= 32), size);

  const mac = draw(macIcon);
  const png = async (size: number) => (await mac(size)).png;
  writeFileSync(
    join(BUILD, "icon.icns"),
    icns([
      ["ic04", argb(await mac(16))],
      ["ic11", await png(32)],
      ["ic05", argb(await mac(32))],
      ["ic12", await png(64)],
      ["ic07", await png(128)],
      ["ic13", await png(256)],
      ["ic08", await png(256)],
      ["ic14", await png(512)],
      ["ic09", await png(512)],
      ["ic10", await png(1024)],
    ]),
  );
  const full = draw(icon);
  const images: Image[] = [];
  for (const size of [16, 24, 32, 48, 64, 128, 256]) images.push(await full(size));
  writeFileSync(join(BUILD, "icon.ico"), ico(images));
  writeFileSync(join(BUILD, "icon.png"), (await full(512)).png);

  writeFileSync(join(IMAGES, "icon.svg"), icon());
  const plain = (ink: string, core: string) => svg("14 14 72 72", mark(ink, ink, core));
  writeFileSync(join(IMAGES, "mark-light.svg"), plain("#0b0e14", "#2f45f5"));
  writeFileSync(join(IMAGES, "mark-dark.svg"), plain("#eceef3", "#4458ff"));
}

main().then(
  () => app.exit(0),
  (error: unknown) => {
    console.error(error);
    app.exit(1);
  },
);
