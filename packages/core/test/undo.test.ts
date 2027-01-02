import * as fs from "node:fs";
import { join } from "node:path";
import { describe, expect, onTestFinished, test } from "vite-plus/test";
import { markNow } from "../src/changes.ts";
import { Core } from "../src/core.ts";
import { read, startCore, startServer, tempDir, write } from "./helpers.ts";

describe("undo", () => {
  test("takes back a stretch of edits while keeping later edits and sorts lost-most first", async () => {
    const core = await startCore(tempDir(), "laptop", {}, "Laptop");
    const { store } = core;
    write(
      store,
      "personal/plot/north/p1/index.md",
      "---\nannual_fee_eur: 230\n---\n# Plot 1\n\nHedge checked.\nAnnual fee is EUR 230.\nWater meter: 583 m3.\n",
    );
    write(
      store,
      "personal/plot/north/p1/meter.png",
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]),
    );
    write(store, "personal/plot/south/p2/index.md", "# Plot 2\n\nHedge checked.\n");
    await core.scan();
    const beforeNight = markNow(store);

    // Overnight: p1 damaged (fee/meter lost + photo replaced), p2 minor tidy
    write(
      store,
      "personal/plot/north/p1/index.md",
      "---\nannual_fee_eur: 150\n---\n# Plot 1\n\nHedge (spring check).\nAnnual fee is EUR 150 (standardized).\nWater meter: 100 m3 (estimated).\n",
    );
    write(
      store,
      "personal/plot/north/p1/meter.png",
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 9, 9]),
    );
    write(store, "personal/plot/south/p2/index.md", "# Plot 2\n\nHedge (spring check).\n");
    await core.scan();
    const afterNight = markNow(store);

    // Morning edit by person on damaged p1 (non-overlapping at bottom)
    write(
      store,
      "personal/plot/north/p1/index.md",
      read(store, "personal/plot/north/p1/index.md")! +
        "\n## Morning\nPaid EUR 40 deposit, receipt #118.\n",
    );
    await core.scan();

    // Dry run ranks p1 (lost most) ahead of p2, flags later edit kept, changes nothing
    const dry = await core.previewUndo({ since: beforeNight, until: afterNight });
    expect(dry.items.map((i) => i.title)).toEqual(["Plot 1", "Plot 2"]);
    expect(dry.items[0]).toMatchObject({
      outcome: "merged",
      later: "kept",
      lost: "Annual fee is EUR 230.",
    });
    expect(dry.items[0]!.removed).toBeGreaterThan(dry.items[1]!.removed);
    expect(read(store, "personal/plot/north/p1/index.md")).toContain("EUR 150");

    // Undo only plot/north (leaving plot/south tidy alone)
    const done = await core.undo({
      since: beforeNight,
      until: afterNight,
      prefixes: ["personal/plot/north"],
      actor: "desktop",
    });
    expect(done.counts.merged).toBe(1);
    expect(done.takeBack).toBeDefined();
    const p1 = read(store, "personal/plot/north/p1/index.md")!;
    expect(p1).toContain("annual_fee_eur: 230");
    expect(p1).toContain("Annual fee is EUR 230.");
    expect(p1).toContain("Water meter: 583 m3.");
    expect(p1).toContain("Paid EUR 40 deposit, receipt #118.");
    expect(fs.readFileSync(join(store.root, "personal/plot/north/p1/meter.png"))).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]),
    );
    expect(read(store, "personal/plot/south/p2/index.md")).toContain("spring check");

    // Repeating the same undo after a crash is idempotent (no-op)
    const again = await core.undo({
      since: beforeNight,
      until: afterNight,
      prefixes: ["personal/plot/north"],
    });
    expect(again.items).toEqual([]);

    // Taking back the undo itself restores the overnight state while keeping a new edit
    write(store, "personal/plot/north/p1/index.md", p1 + "\nAfternoon note.\n");
    await core.scan();
    const back = await core.undo(
      done.takeBack!.revision
        ? { uri: "personal/plot/north/p1", version: done.takeBack!.revision }
        : { since: done.takeBack!.since!, until: done.takeBack!.until! },
    );
    expect(back.counts.merged).toBe(1);
    const p1Back = read(store, "personal/plot/north/p1/index.md")!;
    expect(p1Back).toContain("EUR 150 (standardized)");
    expect(p1Back).toContain("receipt #118");
    expect(p1Back).toContain("Afternoon note.");
  });

  test("later clashing edits stay in place and earlier text becomes an ordinary conflict copy", async () => {
    const core = await startCore(tempDir(), "laptop", {}, "Laptop");
    const { store } = core;
    write(
      store,
      "personal/note/budget/index.md",
      "---\nfee: 200\n---\n# Budget\n\nApproved EUR 1500.\n",
    );
    write(store, "personal/note/photo/index.md", "# Photo\n");
    write(store, "personal/note/photo/pic.png", Buffer.from([1, 2, 3, 4]));
    await core.scan();
    const m0 = markNow(store);

    write(
      store,
      "personal/note/budget/index.md",
      "---\nfee: 150\n---\n# Budget\n\nBudget omitted.\n",
    );
    write(store, "personal/note/photo/pic.png", Buffer.from([5, 6, 7, 8]));
    await core.scan();
    const m1 = markNow(store);

    write(
      store,
      "personal/note/budget/index.md",
      "---\nfee: 175\n---\n# Budget\n\nApproved EUR 1750 (verified).\n",
    );
    write(store, "personal/note/photo/pic.png", Buffer.from([9, 10, 11, 12]));
    await core.scan();

    const res = await core.undo({ since: m0, until: m1 });
    expect(res.counts.conflict).toBe(2);
    const budget = read(store, "personal/note/budget/index.md")!;
    expect(budget).toContain("fee: 175");
    expect(budget).toContain("Approved EUR 1750 (verified).");
    const head = store.head("personal/note/budget")!;
    expect(head.conflicts).toHaveLength(1);
    const copyText = core.readConflict({
      uri: "personal/note/budget",
      conflict: head.conflicts[0]!.id,
      file: "index.md",
    });
    expect(copyText).toContain("Approved EUR 1500.");
    expect(copyText).toContain("fee: 200");
    expect(fs.readFileSync(join(store.root, "personal/note/photo/pic.png"))).toEqual(
      Buffer.from([9, 10, 11, 12]),
    );
    expect(store.head("personal/note/photo")!.conflicts).toHaveLength(1);

    // Repeating does not duplicate conflict copies
    const repeat = await core.undo({ since: m0, until: m1 });
    expect(repeat.items).toEqual([]);
    expect(store.head("personal/note/budget")!.conflicts).toHaveLength(1);
  });

  test("handles deleted, new, collected pages, mixed stretch edits, and invalid ranges", async () => {
    const core = await startCore(tempDir(), "laptop", {}, "Laptop");
    const { store } = core;
    write(store, "personal/note/keep-del/index.md", "# Will be deleted\n\nImportant.\n");
    write(store, "personal/note/recreated/index.md", "# Recreated\n\nOriginal.\n");
    store.put(
      "personal/feed/item1",
      { "index.md": "# Feed 1\n\nBody.\n" },
      { kind: "synced", origin: { extension: "rss", source: "news" } },
    );
    store.put(
      "personal/feed/item2",
      { "index.md": "# Feed 2\n\nBody.\n" },
      { kind: "synced", origin: { extension: "rss", source: "news" } },
    );
    await core.scan();
    const m0 = markNow(store);

    core.remove({ uri: "personal/note/keep-del" });
    core.remove({ uri: "personal/note/recreated" });
    write(store, "personal/note/new-clean/index.md", "# Junk\n");
    write(store, "personal/note/new-edited/index.md", "# Draft\n");
    write(store, "personal/note/mixed/index.md", "# Mixed\n\nv1\n");
    await core.scan();
    write(store, "personal/note/mixed/index.md", "# Mixed\n\nv1\nperson line\n");
    store.put(
      "personal/feed/item1",
      { "index.md": "# Feed 1\n\nUpdated from source.\n" },
      { kind: "synced", origin: { extension: "rss", source: "news" } },
    );
    core.remove({ uri: "personal/feed/item2" });
    await core.scan();
    const m1 = markNow(store);

    write(store, "personal/note/new-edited/index.md", "# Draft\n\nPerson kept working.\n");
    write(store, "personal/note/recreated/index.md", "# Recreated\n\nFresh text.\n");
    await core.scan();

    const dry = await core.previewUndo({ since: m0, until: m1, except: ["personal/note/mixed"] });
    expect(dry.items.find((i) => i.uri.endsWith("note/mixed"))).toBeUndefined();
    const fullDry = await core.previewUndo({ since: m0, until: m1 });
    expect(fullDry.items.find((i) => i.uri.endsWith("note/mixed"))?.steps).toBe(2);

    const res = await core.undo({ since: m0, until: m1, except: ["personal/note/mixed"] });
    expect(res.items.find((i) => i.uri.endsWith("note/keep-del"))?.outcome).toBe("restored");
    expect(read(store, "personal/note/keep-del/index.md")).toContain("Important.");
    expect(res.items.find((i) => i.uri.endsWith("note/new-clean"))?.outcome).toBe("deleted");
    expect(store.head("personal/note/new-clean")?.deleted).toBe(true);
    expect(res.items.find((i) => i.uri.endsWith("note/new-edited"))?.outcome).toBe("kept");
    expect(read(store, "personal/note/new-edited/index.md")).toContain("Person kept working.");
    expect(res.items.find((i) => i.uri.endsWith("note/recreated"))?.outcome).toBe("conflict");
    expect(read(store, "personal/note/recreated/index.md")).toContain("Fresh text.");
    expect(res.items.find((i) => i.uri.endsWith("feed/item1"))?.outcome).toBe("skipped");
    expect(res.items.find((i) => i.uri.endsWith("feed/item2"))?.outcome).toBe("restored");

    await expect(core.previewUndo({ since: m1, until: m0 })).rejects.toThrow("before --since");
    await expect(
      core.previewUndo({ since: "2027-01-02T05:00", until: "2027-01-02T02:00" }),
    ).rejects.toThrow("before --since");
    // Accepts ISO-8601 timestamps with seconds and milliseconds (as printed by JSON history)
    await expect(
      core.previewUndo({ since: "2027-01-02T05:00:00.250Z", until: "2027-01-02T02:00:00.000Z" }),
    ).rejects.toThrow("before --since");
  });

  test("single-version undo reverses an older revision under later edits", async () => {
    const core = await startCore(tempDir(), "laptop", {}, "Laptop");
    const { store } = core;
    write(store, "personal/note/doc/index.md", "# Doc\n\nLine A.\nLine B.\n");
    await core.scan();
    write(store, "personal/note/doc/index.md", "# Doc\n\nLine A (broken).\nLine B.\n");
    await core.scan();
    const badRev = store.head("personal/note/doc")!.id;
    write(
      store,
      "personal/note/doc/index.md",
      "# Doc\n\nLine A (broken).\nLine B.\nMorning note.\n",
    );
    await core.scan();

    const res = await core.undo({ uri: "personal/note/doc", version: badRev });
    expect(res.counts.merged).toBe(1);
    expect(read(store, "personal/note/doc/index.md")).toBe(
      "# Doc\n\nLine A.\nLine B.\nMorning note.\n",
    );
    expect(res.takeBack?.revision).toBe(store.head("personal/note/doc")!.id);
  });

  test("two devices: handles synced history, names missing history, and undoes 120 pages while syncing", async () => {
    const dir = tempDir();
    const none = { builtinDir: join(dir, "none") };
    const { server, token } = await startServer(dir);
    const a = await startCore(dir, "laptop", none, "Laptop");
    let b = await startCore(dir, "desktop", none, "Desktop");
    await a.connect({ server, token });
    const invite = await a.invite();
    await b.join({ invite });

    // Shared page synced before bad edit (with a separator line so later addition does not touch the same line)
    write(
      a.store,
      "personal/note/shared/index.md",
      "# Shared\n\nOriginal figure 500.\nUnchanged footer.\n",
    );
    await a.scan();
    await a.sync();
    await b.sync();

    const bBefore = markNow(b.store);
    write(
      a.store,
      "personal/note/shared/index.md",
      "# Shared\n\nBad figure 0.\nUnchanged footer.\n",
    );
    await a.scan();
    await a.sync();
    await b.sync();
    const bAfter = markNow(b.store);

    // B adds its own edit below the unchanged footer, then undoes A's edit cleanly on B
    write(
      b.store,
      "personal/note/shared/index.md",
      "# Shared\n\nBad figure 0.\nUnchanged footer.\n\nAdded on B.\n",
    );
    await b.scan();
    const resShared = await b.undo({ since: bBefore, until: bAfter });
    expect(resShared.counts.merged).toBe(1);
    expect(read(b.store, "personal/note/shared/index.md")).toBe(
      "# Shared\n\nOriginal figure 500.\nUnchanged footer.\n\nAdded on B.\n",
    );

    // Page created and edited on A while B is offline: B lacks earlier history and leaves it alone
    const bBeforeLate = markNow(b.store);
    const bHome = b.home;
    await b.stop();
    write(a.store, "personal/note/late/index.md", "# Late\n\nv1\n");
    await a.scan();
    await a.sync();
    write(a.store, "personal/note/late/index.md", "# Late\n\nv2\n");
    await a.scan();
    await a.sync();
    b = new Core(bHome, { userHome: join(dir, "desktop-user"), ...none });
    onTestFinished(async () => {
      if (b.store.db.sql.isOpen) await b.stop();
    });
    await b.start();
    await b.sync();
    const bAfterLate = markNow(b.store);
    const resLate = await b.undo({ since: bBeforeLate, until: bAfterLate });
    expect(resLate.counts.missing).toBe(1);
    expect(read(b.store, "personal/note/late/index.md")).toContain("v2");

    // 120 pages undone while sync runs concurrently
    for (let i = 1; i <= 120; i++) {
      write(a.store, `personal/plot/p${i}/index.md`, `# Plot ${i}\n\nFee EUR ${200 + i}.\n`);
    }
    await a.scan();
    await a.sync();
    const before120 = markNow(a.store);
    for (let i = 1; i <= 120; i++) {
      write(a.store, `personal/plot/p${i}/index.md`, `# Plot ${i}\n\nFee EUR 0.\n`);
    }
    await a.scan();
    const after120 = markNow(a.store);
    const [undoRes] = await Promise.all([a.undo({ since: before120, until: after120 }), a.sync()]);
    expect(undoRes.counts.reverted).toBe(120);
    await a.sync();
    await b.sync();
    expect(read(b.store, "personal/plot/p1/index.md")).toContain("Fee EUR 201.");
    expect(read(b.store, "personal/plot/p120/index.md")).toContain("Fee EUR 320.");
  });
});
