import * as fs from "node:fs";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { Core } from "../src/core.ts";
import { pathOf } from "../src/names.ts";
import { eventually, files, startCore, startServer, tempDir } from "./helpers.ts";

function writeExtractor(dir: string, version: string, body: string, name = "mock-reader") {
  files(dir, {
    [`${name}/package.json`]: {
      name,
      version,
      type: "module",
      sowuu: { title: "Mock reader", api: 1, owns: [], collector: "collector.ts" },
    },
    [`${name}/collector.ts`]: body,
  });
}

test("extracts text and OCR pages into search and read, marks provenance, and runs once per file", async () => {
  const dir = tempDir();
  const builtins = join(dir, "builtins");
  const log = join(dir, "calls.log");
  writeExtractor(
    builtins,
    "1.0.0",
    `
      import { appendFileSync, readFileSync } from "node:fs";
      import { defineCollector } from "@sowuu/sdk";
      export default defineCollector((ctx) => {
        ctx.extractor({
          id: "reader",
          title: "Mock reader",
          extensions: [".bin", ".pic"],
          methods: ["text", "ocr"],
          version: "1",
          async extract({ path, name }) {
            appendFileSync(${JSON.stringify(log)}, name + "\\n");
            const raw = readFileSync(path).subarray(1).toString("utf8");
            if (raw === "LOCKED") return { status: "password-protected", reason: "Encrypted" };
            if (raw === "BROKEN") return { status: "unreadable", reason: "Corrupt header" };
            if (raw === "BLANK") return { status: "empty" };
            if (name.endsWith(".pic"))
              return { status: "ok", pages: [{ page: 1, method: "ocr", text: raw }] };
            return {
              status: "ok",
              pages: [
                { page: 1, method: "text", text: "cover page" },
                { page: 2, method: "text", text: raw },
              ],
            };
          },
        });
      });
    `,
  );

  const core = await startCore(dir, "desk", { builtinDir: builtins });
  const uri = "sowuu://personal/note/papers";
  const bin = (text: string) => Buffer.concat([Buffer.from([0]), Buffer.from(text)]);
  core.write({
    uri,
    files: {
      "index.md": "# Papers\n",
      "contract.bin": bin("clause alpha-9981"),
      "receipt.pic": bin("Total 347.00 EUR"),
      "locked.bin": bin("LOCKED"),
      "broken.bin": bin("BROKEN"),
      "empty.pic": bin("BLANK"),
    },
  });
  core.extractors.kick(0);

  await eventually(() => {
    const hits = core.search({ query: "alpha-9981" });
    expect(hits).toHaveLength(1);
    expect(hits[0]!.matches[0]).toMatchObject({
      path: "contract.bin",
      page: 2,
      method: "text",
    });
  });

  await eventually(() => {
    const ocrHits = core.search({ query: "347.00" });
    expect(ocrHits).toHaveLength(1);
    expect(ocrHits[0]!.matches[0]).toMatchObject({
      path: "receipt.pic",
      page: 1,
      method: "ocr",
    });
  });

  const preview = core.read({ uri, preview: true })?.preview;
  expect(preview?.files.find((f) => f.file === "receipt.pic")).toMatchObject({ method: "ocr" });
  expect(preview?.files.find((f) => f.file === "contract.bin")).toMatchObject({ method: "text" });

  const readPic = await core.readFile({ uri, file: "receipt.pic" });
  expect(readPic).toMatchObject({
    method: "ocr",
    extracted: { method: "ocr", pages: [{ page: 1, method: "ocr", text: "Total 347.00 EUR" }] },
  });

  await eventually(() => {
    const unsearched = core.unsearched({});
    expect(unsearched.files.map((f) => [f.path, f.reason]).sort()).toEqual([
      ["broken.bin", "unreadable"],
      ["locked.bin", "password-protected"],
    ]);
  });

  // Re-kicking must not retry terminal files or already-extracted files.
  const callsBefore = fs.readFileSync(log, "utf8").trim().split("\n").length;
  expect(callsBefore).toBe(5);
  core.extractors.kick(0);
  await new Promise((r) => setTimeout(r, 200));
  expect(fs.readFileSync(log, "utf8").trim().split("\n").length).toBe(5);

  // Turning the extension off removes its extracted text from search and read.
  await core.enableExtension({ id: "mock-reader", enabled: false });
  expect(core.search({ query: "alpha-9981" })).toEqual([]);
  const afterOff = await core.readFile({ uri, file: "receipt.pic" });
  expect(afterOff && "extracted" in afterOff ? afterOff.extracted : undefined).toBeUndefined();
});

test("re-extracts after extension version bump and supports pause/resume", async () => {
  const dir = tempDir();
  const builtins = join(dir, "builtins");
  const code = (token: string, delayMs = 0) => `
    import { defineCollector } from "@sowuu/sdk";
    export default defineCollector((ctx) => {
      ctx.extractor({
        id: "reader",
        title: "Versioned reader",
        extensions: [".doc"],
        methods: ["text"],
        version: "1",
        async extract({ signal }) {
          if (${delayMs} > 0) {
            await new Promise((resolve, reject) => {
              const t = setTimeout(resolve, ${delayMs});
              signal.addEventListener("abort", () => { clearTimeout(t); reject(signal.reason); });
            });
          }
          return { status: "ok", pages: [{ page: 1, method: "text", text: ${JSON.stringify(token)} }] };
        },
      });
    });
  `;
  writeExtractor(builtins, "1.0.0", code("token-v1-old"));

  const core1 = await startCore(dir, "desk", { builtinDir: builtins });
  const uri = "sowuu://personal/note/upgrade";
  core1.write({ uri, files: { "index.md": "# Upgrade\n", "a.doc": Buffer.from([0, 1, 2, 3]) } });
  core1.extractors.kick(0);
  await eventually(() => expect(core1.search({ query: "token-v1-old" })).toHaveLength(1));
  await core1.stop();

  // Upgrade extension version and restart: cached v1 entry refreshes without user action.
  writeExtractor(builtins, "2.0.0", code("token-v2-better"));
  const core2 = new Core(join(dir, "desk"), {
    userHome: join(dir, "desk-user"),
    builtinDir: builtins,
  });
  try {
    await core2.start();
    await core2.extensions.reconcile();
    core2.extractors.kick(0);
    await eventually(() => expect(core2.search({ query: "token-v2-better" })).toHaveLength(1));
    expect(core2.search({ query: "token-v1-old" })).toEqual([]);

    // Pause stops in-flight extraction, resume continues it.
    await core2.pause();
    core2.write({ uri, files: { "index.md": "# Upgrade\n", "b.doc": Buffer.from([0, 9, 9, 9]) } });
    core2.extractors.kick(0);
    await new Promise((r) => setTimeout(r, 150));
    const bHash = () => core2.store.head(pathOf(uri))!.files.find((f) => f.path === "b.doc")!.hash;
    expect(core2.store.extractedOf(bHash())).toBeNull();
    await core2.resume();
    core2.extractors.kick(0);
    await eventually(() =>
      expect(core2.store.extractedOf(bHash())).toMatchObject({ status: "ok" }),
    );
  } finally {
    await core2.stop();
  }
});

test("reports unavailable state and names a peer device that can read the format", async () => {
  const dir = tempDir();
  const server = await startServer(dir);
  const macBuiltins = join(dir, "mac-builtins");
  const winBuiltins = join(dir, "win-builtins");
  writeExtractor(
    macBuiltins,
    "1.0.0",
    `
      import { defineCollector } from "@sowuu/sdk";
      export default defineCollector((ctx) => {
        ctx.extractor({
          id: "image",
          title: "Pictures",
          extensions: [".jpg"],
          methods: ["ocr"],
          extract: async () => ({ status: "ok", pages: [{ page: 1, method: "ocr", text: "Hello" }] }),
        });
      });
    `,
  );
  writeExtractor(
    winBuiltins,
    "1.0.0",
    `
      import { defineCollector } from "@sowuu/sdk";
      export default defineCollector((ctx) => {
        ctx.extractor({
          id: "image",
          title: "Pictures",
          extensions: [".jpg"],
          methods: [],
          extract: async () => ({ status: "unavailable", reason: "No OCR engine on this device" }),
        });
      });
    `,
  );

  const mac = await startCore(dir, "mac", { builtinDir: macBuiltins }, "Mac Studio");
  const win = await startCore(dir, "win", { builtinDir: winBuiltins }, "Work PC");
  await mac.connect(server);
  await win.join({ invite: await mac.invite() });

  const uri = "sowuu://personal/note/photos";
  win.write({
    uri,
    files: { "index.md": "# Photos\n", "letter.jpg": Buffer.from([0xff, 0xd8, 0xff, 0, 1, 2]) },
  });
  win.extractors.kick(0);

  await eventually(async () => {
    await mac.sync();
    await win.sync();
    const unsearched = win.unsearched({});
    expect(unsearched.files).toMatchObject([
      { path: "letter.jpg", reason: "unavailable", elsewhere: "Mac Studio" },
    ]);
  });

  const readRes = await win.readFile({ uri, file: "letter.jpg" });
  expect(readRes).toMatchObject({
    extraction: { status: "unavailable", elsewhere: "Mac Studio" },
  });
});
