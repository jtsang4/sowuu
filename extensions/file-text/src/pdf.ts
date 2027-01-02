import * as fs from "node:fs";
import type { ExtractedPage, ExtractionResult } from "@sowuu/sdk";
import { getDocumentProxy } from "unpdf";
import { recognisePages } from "./ocr.ts";

const MAX_PAGES = 200;
/** A page with fewer characters can be a picture with a stamp, as many apps for scanning add one. */
const FEW = 100;

type Document = Awaited<ReturnType<typeof getDocumentProxy>>;

async function textOf(pdf: Document, page: number): Promise<string> {
  const { items } = await (await pdf.getPage(page)).getTextContent();
  // Spaces are items too. Another one between two items would be in the middle of a word or a number.
  const text = items.map((i) => ("str" in i ? i.str + (i.hasEOL ? "\n" : "") : "")).join("");
  const lines = text.split("\n").map((line) => line.replace(/\s+/g, " ").trim());
  return lines.filter(Boolean).join("\n");
}

const lengthOf = (text: string) => text.replace(/\s+/g, "").length;

export async function readPdf(
  path: string,
  canRecognise: boolean,
  signal: AbortSignal,
): Promise<ExtractionResult> {
  let pdf: Document | undefined;
  try {
    pdf = await getDocumentProxy(new Uint8Array(fs.readFileSync(path)), {
      useSystemFonts: false,
      disableFontFace: true,
      verbosity: 0,
    });
    const count = Math.min(pdf.numPages, MAX_PAGES);
    const pages: ExtractedPage[] = [];
    for (let page = 1; page <= count; page++) {
      signal.throwIfAborted();
      pages.push({ page, method: "text", text: await textOf(pdf, page) });
    }
    const poor = pages.filter(({ text }) => lengthOf(text) < FEW);
    let isPartial = pdf.numPages > count;
    if (canRecognise && poor.length) {
      const seen = await recognisePages(
        path,
        poor.map(({ page }) => page),
        signal,
      );
      for (const found of poor) {
        const text = seen.get(found.page);
        // A page that says little is read exactly as it is, unless the picture of it says more.
        if (text === undefined) isPartial = true;
        else if (lengthOf(text) > lengthOf(found.text) + 5)
          Object.assign(found, { method: "recognised", text });
      }
    } else if (poor.some(({ text }) => !text)) {
      if (poor.length === count && poor.every(({ text }) => !text))
        return { status: "unavailable", reason: "Nothing here recognises scanned PDFs" };
      isPartial = true;
    }
    return { status: "ok", pages, truncated: isPartial };
  } catch (error) {
    signal.throwIfAborted();
    const { name, message } = error as Error;
    if (name === "PasswordException") return { status: "password-protected" };
    return { status: "unreadable", reason: message };
  } finally {
    await pdf?.loadingTask.destroy().catch(() => {});
  }
}
