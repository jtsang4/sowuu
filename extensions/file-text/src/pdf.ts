import * as fs from "node:fs";
import type { ExtractedPage, ExtractionResult } from "@sowuu/sdk";
import { getDocumentProxy } from "unpdf";
import { ocrPdfPages } from "./ocr.ts";
import type { OcrCapabilities } from "./ocr.ts";
import { capPages, MAX_FILE } from "./office.ts";

const joinItems = (items: readonly { str?: string; hasEOL?: boolean }[]) =>
  items
    .map((i) => (i.str ? i.str + (i.hasEOL ? "\n" : " ") : ""))
    .join("")
    .split("\n")
    .map((l) => l.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");

export async function extractPdf(
  filePath: string,
  size: number,
  caps: OcrCapabilities,
  signal: AbortSignal,
): Promise<ExtractionResult> {
  if (size > MAX_FILE) return { status: "too-large", reason: "File exceeds 50 MB limit" };
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(fs.readFileSync(filePath));
  } catch (e) {
    return { status: "unreadable", reason: (e as Error).message };
  }
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>> | undefined;
  try {
    pdf = await getDocumentProxy(bytes, {
      isEvalSupported: false,
      useSystemFonts: false,
      disableFontFace: true,
      verbosity: 0,
    } as Parameters<typeof getDocumentProxy>[1]);
    const count = Math.min(pdf.numPages, 200);
    let truncated = pdf.numPages > 200;
    const byPage = new Map<number, ExtractedPage>();
    const needOcr: number[] = [];
    for (let i = 1; i <= count; i++) {
      if (signal.aborted) throw signal.reason;
      const tc = await (await pdf.getPage(i)).getTextContent();
      const text = joinItems(tc.items as { str?: string; hasEOL?: boolean }[]);
      if (text.replace(/\s+/g, "").length >= 5) byPage.set(i, { page: i, method: "text", text });
      else needOcr.push(i);
    }
    if (needOcr.length) {
      const res = caps.pdf
        ? await ocrPdfPages(filePath, needOcr, signal)
        : ({ status: "unavailable", reason: "No OCR engine on this device" } as const);
      if (res.status === "unavailable") {
        if (!byPage.size) return res;
        truncated = true;
      } else {
        for (const [page, text] of res.texts)
          if (text) byPage.set(page, { page, method: "ocr", text });
      }
    }
    const ordered = Array.from({ length: count }, (_, i) => byPage.get(i + 1)).filter(
      (p): p is ExtractedPage => p !== undefined,
    );
    return capPages(ordered, truncated);
  } catch (e) {
    if (signal.aborted) throw e;
    const err = e as { name?: string; message?: string };
    if (err?.name === "PasswordException" || /password/i.test(err?.message ?? ""))
      return { status: "password-protected", reason: "PDF is password-protected" };
    return { status: "unreadable", reason: err?.message ?? String(e) };
  } finally {
    const p = pdf as { destroy?: () => Promise<void>; cleanup?: () => Promise<void> } | undefined;
    await (p?.destroy?.() ?? p?.cleanup?.())?.catch(() => {});
  }
}
