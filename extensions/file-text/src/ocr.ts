import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";

const execAsync = promisify(execFile);
const NO_OCR = { status: "unavailable", reason: "No OCR engine on this device" } as const;
const disabled = () => process.env.SOWUU_DISABLE_OCR === "1" || process.platform === "win32";
export type OcrCapabilities = { image: boolean; pdf: boolean };

const MAC_SCRIPT = `ObjC.import("Foundation");ObjC.import("Vision");ObjC.import("PDFKit");ObjC.import("AppKit");
function ocr(h){const r=$.VNRecognizeTextRequest.alloc.init;r.recognitionLevel=$.VNRequestTextRecognitionLevelAccurate;r.usesLanguageCorrection=true;if(r.respondsToSelector("setAutomaticallyDetectsLanguage:"))r.automaticallyDetectsLanguage=true;if(!h.performRequestsError($([r]),Ref()))return"";const o=[];for(let i=0;i<r.results.count;i++){const c=r.results.objectAtIndex(i).topCandidates(1);if(c.count>0)o.push(ObjC.unwrap(c.objectAtIndex(0).string));}return o.join("\\n");}
function run(a){const u=$.NSURL.fileURLWithPath(a[1]);if(a[0]==="img"){const h=$.VNImageRequestHandler.alloc.initWithURLOptions(u,$({}));return h.isNil()?"":ocr(h);}const d=$.PDFDocument.alloc.initWithURL(u);if(!d||d.isNil()||d.isLocked)return"{}";const res={};for(let k=2;k<a.length;k++){const p=Number(a[k]),pg=d.pageAtIndex(p-1);if(!pg||pg.isNil())continue;const b=pg.boundsForBox(0),s=150/72,img=pg.thumbnailOfSizeForBox($.NSMakeSize(Math.max(1,b.size.width*s),Math.max(1,b.size.height*s)),0);res[p]=ocr($.VNImageRequestHandler.alloc.initWithDataOptions(img.TIFFRepresentation,$({})));}return JSON.stringify(res);}`;

const canRun = (cmd: string, args: string[]) => {
  try {
    execFileSync(cmd, args, { stdio: "ignore", timeout: 3000, windowsHide: true });
    return true;
  } catch {
    return false;
  }
};

export function detectOcr(): OcrCapabilities {
  if (disabled()) return { image: false, pdf: false };
  if (process.platform === "darwin") {
    const ok = canRun("/usr/bin/osascript", ["-l", "JavaScript", "-e", "1"]);
    return { image: ok, pdf: ok };
  }
  return { image: canRun("tesseract", ["--version"]), pdf: false };
}

const runCmd = (cmd: string, args: string[], signal: AbortSignal) =>
  execAsync(cmd, args, {
    signal,
    timeout: 30_000,
    killSignal: "SIGKILL",
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
  }).then((r) => r.stdout);

const runOcr = async <T>(signal: AbortSignal, fn: () => Promise<T>): Promise<T | typeof NO_OCR> => {
  if (disabled()) return NO_OCR;
  try {
    return await fn();
  } catch (error) {
    if (signal.aborted) throw error;
    return NO_OCR;
  }
};

export const ocrImage = (filePath: string, signal: AbortSignal) =>
  runOcr(signal, async () => {
    const [cmd, args] =
      process.platform === "darwin"
        ? ["/usr/bin/osascript", ["-l", "JavaScript", "-e", MAC_SCRIPT, "img", filePath]]
        : ["tesseract", [filePath, "stdout", "--psm", "3"]];
    return { status: "ok" as const, text: (await runCmd(cmd, args, signal)).trim() };
  });

export const ocrPdfPages = (filePath: string, pages: number[], signal: AbortSignal) =>
  runOcr(signal, async () => {
    if (process.platform !== "darwin") return NO_OCR;
    const texts = new Map<number, string>();
    for (let i = 0; i < pages.length; i += 10) {
      const batch = pages.slice(i, i + 10).map(String);
      const out = await runCmd(
        "/usr/bin/osascript",
        ["-l", "JavaScript", "-e", MAC_SCRIPT, "pdf", filePath, ...batch],
        signal,
      );
      for (const [k, v] of Object.entries(JSON.parse(out || "{}") as Record<string, string>))
        texts.set(Number(k), v.trim());
    }
    return { status: "ok" as const, texts };
  });
