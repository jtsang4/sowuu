import { defineCollector } from "@sowuu/sdk";
import { detectOcr, ocrImage } from "./ocr.ts";
import { capPages, extractOffice, MAX_FILE } from "./office.ts";
import { extractPdf } from "./pdf.ts";

const VERSION = "1";

export default defineCollector((ctx) => {
  const caps = detectOcr();

  ctx.extractor({
    id: "office",
    title: "Office documents",
    extensions: [".docx", ".odt", ".xlsx"],
    methods: ["text"],
    version: VERSION,
    extract: ({ path, name, size }) => Promise.resolve(extractOffice(path, name, size)),
  });

  ctx.extractor({
    id: "pdf",
    title: "PDF documents",
    extensions: [".pdf"],
    methods: caps.pdf ? ["text", "ocr"] : ["text"],
    version: VERSION,
    extract: ({ path, size, signal }) => extractPdf(path, size, caps, signal),
  });

  ctx.extractor({
    id: "image",
    title: "Pictures",
    extensions: [".png", ".jpg", ".jpeg", ".webp", ".heic"],
    methods: caps.image ? ["ocr"] : [],
    version: VERSION,
    async extract({ path, size, signal }) {
      if (size < 1024) return { status: "empty" };
      if (size > MAX_FILE) return { status: "too-large", reason: "File exceeds 50 MB limit" };
      if (!caps.image) return { status: "unavailable", reason: "No OCR engine on this device" };
      const res = await ocrImage(path, signal);
      if (res.status === "unavailable") return res;
      if (res.text.replace(/\s+/g, "").length < 2) return { status: "empty" };
      return capPages([{ page: 1, method: "ocr", text: res.text }]);
    },
  });
});
