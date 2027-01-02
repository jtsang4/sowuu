import { execFile } from "node:child_process";
import { promisify } from "node:util";

export const NO_OCR = {
  status: "unavailable",
  reason: "Nothing here recognises text in pictures",
} as const;

/** Each page takes about a second, or several at low priority on a busy computer. */
const PAGES_AT_ONCE = 5;
const TIMEOUT = 60_000;
/** Sowuu gives a file five minutes. What was read until then is worth more than nothing. */
const ENOUGH = 3 * 60_000;
/** Pixels on the longer side of a page. Its size in the file can be anything. */
const LONGEST = 3000;

const VISION = `ObjC.import("Vision"); ObjC.import("PDFKit"); ObjC.import("CoreImage"); ObjC.import("ImageIO");
function recognise(handler) {
  const request = $.VNRecognizeTextRequest.alloc.init;
  request.recognitionLevel = 0;
  request.usesLanguageCorrection = true;
  request.automaticallyDetectsLanguage = true;
  if (!handler.performRequestsError($([request]), $())) throw new Error("This is no picture that macOS can read");
  const lines = [];
  for (let i = 0; i < request.results.count; i++) {
    const best = request.results.objectAtIndex(i).topCandidates(1);
    if (best.count) lines.push(best.objectAtIndex(0).string.js);
  }
  return lines.join("\\n");
}
function onWhite(url, options) {
  const src = $.CGImageSourceCreateWithURL(url, $());
  const raw = src && $.CGImageSourceCopyPropertiesAtIndex(src, 0, $());
  const info = raw && ObjC.deepUnwrap(ObjC.castRefToObject(raw));
  if (!info?.HasAlpha) return null;
  const { PixelWidth: w = 0, PixelHeight: h = 0 } = info, max = Math.max(w, h);
  const cap = w > 0 && h > 0 ? Math.ceil(max * Math.min(1, ${2 * LONGEST} / max, ${LONGEST} / Math.sqrt(w * h))) : ${LONGEST};
  const cg = $.CGImageSourceCreateThumbnailAtIndex(src, 0, $({
    kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
    kCGImageSourceThumbnailMaxPixelSize: cap, kCGImageSourceShouldCache: false,
  }));
  if (!cg || ObjC.castRefToObject(cg).isNil()) return null;
  const pic = $.CIImage.imageWithCGImage(cg);
  const white = $.CIImage.imageWithColor($.CIColor.whiteColor).imageByCroppingToRect(pic.extent);
  return recognise($.VNImageRequestHandler.alloc.initWithCIImageOptions(pic.imageByCompositingOverImage(white), options))
    || recognise($.VNImageRequestHandler.alloc.initWithCGImageOptions(cg, options));
}
function run([file, ...numbers]) {
  const url = $.NSURL.fileURLWithPath(file), options = $({});
  if (!numbers.length) {
    // Vision ignores transparency. What is transparent is usually black below, like the text on it.
    const text = onWhite(url, options);
    return text === null ? recognise($.VNImageRequestHandler.alloc.initWithURLOptions(url, options)) : text;
  }
  const pdf = $.PDFDocument.alloc.initWithURL(url), texts = {};
  for (const number of numbers) {
    try {
      const page = pdf.pageAtIndex(number - 1), { width, height } = page.boundsForBox(0).size;
      const scale = Math.min(150 / 72, ${LONGEST} / Math.max(width, height));
      const picture = page.thumbnailOfSizeForBox($.NSMakeSize(width * scale, height * scale), 0);
      texts[number] = recognise($.VNImageRequestHandler.alloc.initWithDataOptions(picture.TIFFRepresentation, options));
    } catch {}
  }
  return JSON.stringify(texts);
}`;

const run = async (program: string, args: string[], signal?: AbortSignal) => {
  const { stdout } = await promisify(execFile)(program, args, {
    signal,
    timeout: TIMEOUT,
    killSignal: "SIGKILL",
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
    // Otherwise Tesseract takes four cores.
    env: { ...process.env, OMP_THREAD_LIMIT: "1" },
  });
  return stdout.trim();
};

/** The limit of a process does not count for those that it starts. */
const osascript = (script: string, args: string[], signal?: AbortSignal) =>
  run(
    "/usr/sbin/taskpolicy",
    ["-m", "1500", "/usr/bin/osascript", "-l", "JavaScript", "-e", script, ...args],
    signal,
  );

/** What this device can recognise text in. */
export async function findOcr(): Promise<{ pictures: boolean; pages: boolean }> {
  const works = (attempt: Promise<string>) => attempt.then(() => true).catch(() => false);
  if (process.env.SOWUU_DISABLE_OCR === "1" || process.platform === "win32")
    return { pictures: false, pages: false };
  if (process.platform !== "darwin")
    return { pictures: await works(run("tesseract", ["--version"])), pages: false };
  const isThere = await works(osascript("0", []));
  return { pictures: isThere, pages: isThere };
}

/** The path is an argument of its own and no part of a script or a command line. */
export const recognise = (path: string, signal: AbortSignal): Promise<string> =>
  process.platform === "darwin"
    ? osascript(VISION, [path], signal)
    : run("tesseract", [path, "stdout"], signal);

/** The texts by page. A page that could not be read is not there. */
export async function recognisePages(path: string, pages: number[], signal: AbortSignal) {
  const texts = new Map<number, string>();
  const until = Date.now() + ENOUGH;
  for (let i = 0; i < pages.length && Date.now() < until; i += PAGES_AT_ONCE) {
    const some = pages.slice(i, i + PAGES_AT_ONCE).map(String);
    try {
      const found = JSON.parse(await osascript(VISION, [path, ...some], signal)) as object;
      for (const [page, text] of Object.entries(found)) texts.set(Number(page), String(text));
    } catch {
      signal.throwIfAborted();
    }
  }
  return texts;
}
