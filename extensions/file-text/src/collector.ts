import { extname } from "node:path";
import { defineCollector } from "@sowuu/sdk";
import { findOcr, NO_OCR, recognise } from "./ocr.ts";
import { readOffice } from "./office.ts";
import { readPdf } from "./pdf.ts";

/** Raise it when the same file would give another text, so that Sowuu reads all of them again. */
const VERSION = "1";

export default defineCollector(async (ctx) => {
  const ocr = await findOcr();

  ctx.extractor({
    id: "office",
    title: "Office documents",
    extensions: [".docx", ".odt", ".xlsx"],
    version: VERSION,
    extract: async ({ path }) => readOffice(path, extname(path)),
  });

  ctx.extractor({
    id: "pdf",
    title: "PDF documents",
    extensions: [".pdf"],
    methods: ocr.pages ? ["text", "recognised"] : ["text"],
    version: VERSION,
    extract: ({ path, signal }) => readPdf(path, ocr.pages, signal),
  });

  ctx.extractor({
    id: "image",
    title: "Pictures",
    extensions: [".png", ".jpg", ".jpeg", ".webp", ".heic"],
    methods: ocr.pictures ? ["recognised"] : [],
    version: VERSION,
    async extract({ path, size, signal }) {
      // An icon.
      if (size < 1024) return { status: "empty" };
      if (!ocr.pictures) return NO_OCR;
      try {
        const text = await recognise(path, signal);
        return { status: "ok", pages: [{ page: 1, method: "recognised", text }] };
      } catch (error) {
        signal.throwIfAborted();
        const { killed, stderr } = error as { killed?: boolean; stderr?: string };
        const last = stderr
          ?.trim()
          .split("\n")
          .at(-1)
          ?.replace(/^.*?execution error: (Error: )*| \(-\d+\)$/g, "");
        return { status: "unreadable", reason: killed ? "It took too long" : last || "No picture" };
      }
    },
  });
});
