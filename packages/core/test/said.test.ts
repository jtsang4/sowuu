import * as fs from "node:fs";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { readSaid } from "../src/said.ts";
import { eventually, startCore, tempDir } from "./helpers.ts";
import { install, publish } from "./mail.ts";

/** Gives what is in `item.json`, and writes down what it gets. */
const COLLECTOR = `
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineCollector } from "@sowuu/sdk";
const item = () => JSON.parse(readFileSync(join(DIR, "item.json"), "utf8"));
export default defineCollector((ctx) => ctx.source({
  id: "talks", title: "Talks", interval: 3600, relation: "own", writes: "talk",
  changes: async () => ({ items: [{ id: "one", version: JSON.stringify(item()) }] }),
  async fetch({ stored }) {
    writeFileSync(join(DIR, "stored.json"), JSON.stringify(stored));
    return { title: "Talk", ...item() };
  },
}));`;

async function collected(item: object) {
  const dir = tempDir();
  const give = (next: object) => fs.writeFileSync(join(dir, "item.json"), JSON.stringify(next));
  give(item);
  const core = await startCore(dir, "laptop");
  const types = `import { defineTypes } from "@sowuu/sdk"; export default defineTypes(() => {});`;
  await install(core, publish(dir, { name: "talk", owns: ["talk"], collector: COLLECTOR, types }));
  const { id } = await core.subscribe({ extension: "talk", source: "talks" });
  await eventually(() => expect(core.list({ prefix: "talk" })).toHaveLength(1));
  const { dir: place, uri } = core.list({ prefix: "talk" })[0]!;
  return {
    core,
    give,
    uri,
    file: join(place, "said.jsonl"),
    run: () => core.runSubscription({ id }),
    stored: () => JSON.parse(fs.readFileSync(join(dir, "stored.json"), "utf8")) as object,
  };
}

test("a source says which words are those of the user, and gets that back later", async () => {
  const said = [
    { text: "Paint it red", at: "2026-12-01T10:00:00Z" },
    { text: "Ship the\nzebra", by: "unknown" },
  ];
  const body = "## User\n\nPaint it red\n\n## Assistant\n\nOk\n\n## User\n\nShip the\nzebra";
  const { core, give, file, run, stored, uri } = await collected({ body, said });
  const lines = () => fs.readFileSync(file, "utf8").trim().split("\n");
  await eventually(() => expect(lines().map((line) => JSON.parse(line))).toEqual(said));
  // The words are in the page, so the search finds them there and only once.
  const [found] = core.search({ query: "zebra" });
  expect(found).toMatchObject({ uri, matches: [{ path: "index.md" }] });
  expect(found!.matches).toHaveLength(1);

  give({ body: "Shorter", keepsFiles: true });
  await run();
  expect(stored()).toMatchObject({ said });
  await eventually(() => expect(fs.existsSync(file)).toBe(false));
});

test("words that the page does not have are refused, and so is a file in the place of them", async () => {
  const { core, give, run, uri } = await collected({ body: "Red" });
  const refused = async (item: object) => {
    give(item);
    const error: unknown = await run().catch((e: unknown) => e);
    expect(core.read({ uri })!.body.trim()).toBe("Red");
    return String(error);
  };
  expect(await refused({ body: "Blue", said: [{ text: "Green" }] })).toContain("Green");
  expect(await refused({ body: "Blue", said: [{ text: "Blue", by: "me" }] })).toContain(
    "said.0.by",
  );
  expect(await refused({ body: "Blue", files: { "said.jsonl": "x" } })).toContain("said.jsonl");
});

test("in a page of the user, a file with this name is a file as any other", async () => {
  const core = await startCore(tempDir(), "laptop");
  const line = `${JSON.stringify({ text: "giraffe" })}\n`;
  core.store.put("personal/note/a", { "index.md": "# A\n", "said.jsonl": line });
  expect(core.search({ query: "giraffe" })).toHaveLength(1);
});

test("readSaid ignores unknown future fields and broken lines, and adding said does not reindex unchanged text", async () => {
  const parsed = readSaid(
    [
      JSON.stringify({ text: "Keep this", at: "2026-12-01T10:00:00Z", future: 1 }),
      JSON.stringify({ text: "Bad writer", by: "bot" }),
      JSON.stringify({ text: "   " }),
      "not json",
      JSON.stringify({ text: "Maybe", by: "unknown" }),
    ].join("\n"),
  );
  expect(parsed).toEqual([
    { text: "Keep this", at: "2026-12-01T10:00:00Z" },
    { text: "Maybe", by: "unknown" },
  ]);

  const core = await startCore(tempDir(), "laptop");
  const path = "personal/talk/one";
  const origin = { extension: "talks", source: "talks" };
  core.store.put(path, { "index.md": "# One\n\nPaint it red\n" }, { kind: "synced", origin });
  const rowid = () =>
    core.store.db.get<{ id: number }>("SELECT id FROM search_content WHERE c0 = ?", path)!.id;
  const before = rowid();
  core.store.put(
    path,
    {
      "index.md": "# One\n\nPaint it red\n",
      "said.jsonl": `${JSON.stringify({ text: "Paint it red" })}\n`,
    },
    { kind: "synced", origin },
  );
  expect(rowid()).toBe(before);
});

test("re-collecting a synced item only to add said.jsonl does not count as stored news", async () => {
  const { core, give, run } = await collected({ body: "Check booth height." });
  const before = core.listSubscriptions()[0]!.state.stored;
  give({ body: "Check booth height.", said: [{ text: "Check booth height." }] });
  const quiet = await run();
  expect(quiet.stored).toBe(before);
  give({
    body: "Check booth height.\n\nIt is 3.2m.",
    said: [{ text: "Check booth height." }],
  });
  const loud = await run();
  expect(loud.stored).toBe(before + 1);
});
