import { execFile, execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const OCR_TIMEOUT = 30_000;
const BATCH_PAGES = 10;

export interface OcrCapabilities {
  image: boolean;
  pdf: boolean;
}

const MAC_SCRIPT = `
ObjC.import("Foundation"); ObjC.import("Vision"); ObjC.import("PDFKit"); ObjC.import("AppKit");
function ocr(h) {
  const r = $.VNRecognizeTextRequest.alloc.init;
  r.recognitionLevel = $.VNRequestTextRecognitionLevelAccurate;
  r.usesLanguageCorrection = true;
  if (r.respondsToSelector("setAutomaticallyDetectsLanguage:")) r.automaticallyDetectsLanguage = true;
  if (!h.performRequestsError($([r]), Ref())) return "";
  const out = [];
  for (let i = 0; i < r.results.count; i++) {
    const c = r.results.objectAtIndex(i).topCandidates(1);
    if (c.count > 0) out.push(ObjC.unwrap(c.objectAtIndex(0).string));
  }
  return out.join("\\n");
}
function run(argv) {
  const url = $.NSURL.fileURLWithPath(argv[1]);
  if (argv[0] === "img") {
    const h = $.VNImageRequestHandler.alloc.initWithURLOptions(url, $({}));
    return h.isNil() ? "" : ocr(h);
  }
  const doc = $.PDFDocument.alloc.initWithURL(url);
  if (!doc || doc.isNil() || doc.isLocked) return "{}";
  const res = {};
  for (let k = 2; k < argv.length; k++) {
    const p = Number(argv[k]), pg = doc.pageAtIndex(p - 1);
    if (!pg || pg.isNil()) continue;
    const b = pg.boundsForBox(0), s = 150.0 / 72.0;
    const img = pg.thumbnailOfSizeForBox($.NSMakeSize(Math.max(1, b.size.width * s), Math.max(1, b.size.height * s)), 0);
    res[p] = ocr($.VNImageRequestHandler.alloc.initWithDataOptions(img.TIFFRepresentation, $({})));
  }
  return JSON.stringify(res);
}
`;

const WIN_SCRIPT = `
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
function Await($op, $t) {
  $m = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' } | Select-Object -First 1
  $m.MakeGenericMethod($t).Invoke($null, @($op)).GetAwaiter().GetResult()
}
$eng = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if (-not $eng) { exit 2 }
$f = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($env:SOWUU_OCR_FILE)) ([Windows.Storage.StorageFile])
[Console]::OutputEncoding = [Text.Encoding]::UTF8
if (-not $env:SOWUU_OCR_PAGES) {
  $st = Await ($f.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  $dec = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($st)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $bmp = Await ($dec.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
  Write-Output (Await ($eng.RecognizeAsync($bmp)) ([Windows.Media.Ocr.OcrResult])).Text
} else {
  $null = [Windows.Data.Pdf.PdfDocument,Windows.Data.Pdf,ContentType=WindowsRuntime]
  $doc = Await ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($f)) ([Windows.Data.Pdf.PdfDocument])
  $out = @{}
  foreach ($p in ($env:SOWUU_OCR_PAGES -split ',')) {
    $idx = [uint32]([int]$p - 1); if ($idx -ge $doc.PageCount) { continue }
    $ms = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
    $doc.GetPage($idx).RenderToStreamAsync($ms).AsTask().GetAwaiter().GetResult()
    $dec = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($ms)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bmp = Await ($dec.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $out[$p] = (Await ($eng.RecognizeAsync($bmp)) ([Windows.Media.Ocr.OcrResult])).Text
  }
  $out | ConvertTo-Json -Compress
}
`;

function canRun(cmd: string, args: string[]): boolean {
  try {
    execFileSync(cmd, args, { stdio: "ignore", timeout: 3000, windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

export function detectOcr(): OcrCapabilities {
  if (process.env.SOWUU_DISABLE_OCR === "1") return { image: false, pdf: false };
  if (process.platform === "darwin") {
    const ok = canRun("/usr/bin/osascript", ["-l", "JavaScript", "-e", "1"]);
    return { image: ok, pdf: ok };
  }
  if (process.platform === "win32") {
    const ok = canRun("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "exit 0"]);
    return { image: ok, pdf: ok };
  }
  const hasTess = canRun("tesseract", ["--version"]);
  return { image: hasTess, pdf: hasTess && canRun("pdftoppm", ["-v"]) };
}

const runCmd = (cmd: string, args: string[], signal: AbortSignal, env?: NodeJS.ProcessEnv) =>
  execFileAsync(cmd, args, {
    signal,
    timeout: OCR_TIMEOUT,
    killSignal: "SIGKILL",
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
    ...(env && { env }),
  }).then((r) => r.stdout);

export async function ocrImage(
  filePath: string,
  signal: AbortSignal,
): Promise<{ status: "ok"; text: string } | { status: "unavailable"; reason: string }> {
  if (process.env.SOWUU_DISABLE_OCR === "1")
    return { status: "unavailable", reason: "No OCR engine on this device" };
  try {
    const out =
      process.platform === "darwin"
        ? await runCmd(
            "/usr/bin/osascript",
            ["-l", "JavaScript", "-e", MAC_SCRIPT, "img", filePath],
            signal,
          )
        : process.platform === "win32"
          ? await runCmd(
              "powershell.exe",
              ["-NoProfile", "-NonInteractive", "-Command", WIN_SCRIPT],
              signal,
              {
                ...process.env,
                SOWUU_OCR_FILE: filePath,
              },
            )
          : await runCmd("tesseract", [filePath, "stdout", "--psm", "3"], signal);
    return { status: "ok", text: out.trim() };
  } catch (error) {
    if (signal.aborted) throw error;
    return { status: "unavailable", reason: "No OCR engine on this device" };
  }
}

export async function ocrPdfPages(
  filePath: string,
  pages: number[],
  signal: AbortSignal,
): Promise<
  { status: "ok"; texts: Map<number, string> } | { status: "unavailable"; reason: string }
> {
  if (process.env.SOWUU_DISABLE_OCR === "1")
    return { status: "unavailable", reason: "No OCR engine on this device" };
  const texts = new Map<number, string>();
  try {
    if (process.platform === "darwin" || process.platform === "win32") {
      for (let i = 0; i < pages.length; i += BATCH_PAGES) {
        const batch = pages.slice(i, i + BATCH_PAGES).map(String);
        const out =
          process.platform === "darwin"
            ? await runCmd(
                "/usr/bin/osascript",
                ["-l", "JavaScript", "-e", MAC_SCRIPT, "pdf", filePath, ...batch],
                signal,
              )
            : await runCmd(
                "powershell.exe",
                ["-NoProfile", "-NonInteractive", "-Command", WIN_SCRIPT],
                signal,
                {
                  ...process.env,
                  SOWUU_OCR_FILE: filePath,
                  SOWUU_OCR_PAGES: batch.join(","),
                },
              );
        for (const [k, v] of Object.entries(JSON.parse(out || "{}") as Record<string, string>))
          texts.set(Number(k), v.trim());
      }
      return { status: "ok", texts };
    }
    const dir = fs.mkdtempSync(join(tmpdir(), "sowuu-ocr-"));
    try {
      for (const page of pages) {
        const prefix = join(dir, `p${page}`);
        await runCmd(
          "pdftoppm",
          ["-png", "-r", "150", "-f", String(page), "-l", String(page), filePath, prefix],
          signal,
        );
        const img = fs.readdirSync(dir).find((f) => f.startsWith(`p${page}`) && f.endsWith(".png"));
        if (img)
          texts.set(
            page,
            (await runCmd("tesseract", [join(dir, img), "stdout", "--psm", "3"], signal)).trim(),
          );
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    return { status: "ok", texts };
  } catch (error) {
    if (signal.aborted) throw error;
    return { status: "unavailable", reason: "No OCR engine on this device" };
  }
}
