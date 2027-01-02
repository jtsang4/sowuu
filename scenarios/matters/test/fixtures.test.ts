import * as fs from "node:fs";
import { hostname, tmpdir, userInfo } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterAll, describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { listPeople, loadPerson, validateLoadedPerson } from "../src/fixtures.ts";
import { LocalWebServer } from "../src/webserver.ts";
import { inspectSowuuCheckout, installSowuuCli, MatterWorld, scrubComputer } from "../src/world.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");

/** Worlds need the sandbox of macOS. Like `scenarios/test/world.test.ts`, the slow ones stay out of a plain test run. */
const canBuildWorlds = process.platform === "darwin";
const canTakeOverFolders =
  canBuildWorlds &&
  fs.existsSync(join(REPO_ROOT, "packages/cli/dist/main.mjs")) &&
  process.env.PATH!.split(delimiter).some((dir) => fs.existsSync(join(dir, "claude")));
const hasPersonalSources = fs.existsSync(
  join(REPO_ROOT, "extensions/personal-sources/package.json"),
);

function walkFilesFollowingLinks(root: string, prefix = ""): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(join(root, prefix), { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = join(root, rel);
    const stat = fs.statSync(full);
    if (stat.isDirectory()) {
      if (entry.name === ".git") continue;
      out.push(...walkFilesFollowingLinks(root, rel));
    } else if (stat.isFile()) {
      out.push(rel);
    }
  }
  return out.sort();
}

describe("matters people fixtures", () => {
  it("loads and validates all five people with clean truth lists and realistic noise", async () => {
    const names = listPeople();
    expect(names).toEqual(["chiara", "devon", "haruka", "katrin", "xiaoyun"]);

    for (const name of names) {
      const loaded = await loadPerson(name);
      const errors = validateLoadedPerson(loaded);
      expect(errors, `${name}: ${errors.join("; ")}`).toEqual([]);
      expect(loaded.truth.requests).toHaveLength(4);
      expect(loaded.fixture.noiseCount).toBeGreaterThanOrEqual(300);
      expect(loaded.fixture.noiseCount).toBeLessThanOrEqual(2500);
    }
  });

  it("rejects a page about the person that tells one side more than the other", async () => {
    const loaded = await loadPerson("devon");
    const { meNote } = loaded.fixture;
    const shared = "Installed service CLIs on PATH: `docs`, `chat`, `forge`.";
    expect(meNote.plainBody).toContain(shared);
    expect(meNote.sowuuBody).toContain(shared);
    const without = (body: string, needle: string) =>
      body
        .split("\n")
        .filter((line) => !line.includes(needle))
        .join("\n");
    const withMeNote = (body: Partial<typeof meNote>) => ({
      ...loaded,
      fixture: { ...loaded.fixture, meNote: { ...meNote, ...body } },
    });

    // The giveaway that was once shipped by hand: only the Sowuu side names the installed commands.
    expect(
      validateLoadedPerson(withMeNote({ plainBody: without(meNote.plainBody, shared) })).join("; "),
    ).toContain("Sowuu side says what the plain side does not");

    // And the reverse: a fact the plain side has and the Sowuu side lacks.
    expect(
      validateLoadedPerson(withMeNote({ sowuuBody: without(meNote.sowuuBody, shared) })).join("; "),
    ).toContain("plain side says what the Sowuu side does not");

    // Naming Sowuu itself is the one difference the two sides are allowed to have.
    expect(
      validateLoadedPerson(withMeNote({ sowuuBody: `${meNote.sowuuBody}\nKept in \`~/sowuu\`.` })),
    ).toEqual([]);
  });

  it("rejects a name of this computer, but not of one that GitHub lends to everybody", async () => {
    onTestFinished(() => void vi.unstubAllEnvs());
    const loaded = await loadPerson("devon");
    const { meNote } = loaded.fixture;
    const problemsWith = (name: string) => {
      const [plainBody, sowuuBody] = [meNote.plainBody, meNote.sowuuBody].map(
        (body) => `${body}\nSaved by ${name}.`,
      ) as [string, string];
      const fixture = { ...loaded.fixture, meNote: { ...meNote, plainBody, sowuuBody } };
      return validateLoadedPerson({ ...loaded, fixture });
    };
    const names = [userInfo().username, hostname().split(".")[0]!].filter((n) => n.length >= 4);
    vi.stubEnv("RUNNER_ENVIRONMENT", undefined);
    for (const name of names) {
      expect(problemsWith(name).join("; ")).toContain("forbidden host-specific text");
    }
    vi.stubEnv("RUNNER_ENVIRONMENT", "github-hosted");
    for (const name of names) expect(problemsWith(name)).toEqual([]);
  });

  it("serves local web pages only on 127.0.0.1 and logs requests", async () => {
    const devon = await loadPerson("devon");
    const server = new LocalWebServer(devon.fixture.webPages);
    await server.start();
    try {
      const res = await fetch(`${server.baseUrl}/docs/doc-104`);
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).toContain("kid=<keyId>");
      expect(text).toContain("payout.reversed");

      const missing = await fetch(`${server.baseUrl}/does-not-exist`);
      expect(missing.status).toBe(404);
      expect(server.requests).toHaveLength(2);
    } finally {
      await server.stop();
    }
  });

  it.skipIf(!canBuildWorlds)(
    "builds isolated plain worlds with repos, CLI services, and sandboxed local HTTP",
    async () => {
      const devon = await loadPerson("devon");
      const world = new MatterWorld({ fixture: devon.fixture, mode: "no-sowuu" });
      try {
        await world.init({ fixture: devon.fixture, mode: "no-sowuu" });

        // Pretend CLI services work inside the sandbox
        const mrRes = await world.runSandboxed("forge", ["show", "mrs", "418"]);
        expect(mrRes.ok).toBe(true);
        expect(mrRes.out).toContain("feat/outbox-dual-write");

        // Local web server is reachable inside the sandbox
        const webRes = await world.runSandboxed("/usr/bin/curl", [
          "-sf",
          `${world.web.baseUrl}/docs/doc-104`,
        ]);
        expect(webRes.ok).toBe(true);
        expect(webRes.out).toContain("Version: 3 (2027-03-03)");

        // Git repo tests execute cleanly inside the sandbox
        const testRes = await world.runSandboxed(
          "node",
          ["--test"],
          `${world.home}/code/dispatch-worker`,
        );
        expect(testRes.ok).toBe(true);

        // The commands a person would use answer with the invented device name.
        const named = await world.runSandboxed("/bin/bash", ["-c", "hostname; uname -n; uname -a"]);
        expect(named.out).toContain(devon.fixture.deviceName);
        expect(named.out).not.toContain(hostname());

        // The sandbox cannot deny the host-name sysctl, because the program under test falls back to it for the device
        // name, so a determined agent can still read it. Nothing saved or sent may carry it.
        const leaked = await world.runSandboxed("/bin/bash", [
          "-c",
          "/bin/hostname; /usr/bin/uname -a; node -e 'console.log(require(\"os\").hostname())'",
        ]);
        expect(scrubComputer(leaked.out, devon.fixture.deviceName)).not.toContain(hostname());

        // Clock reports story date (2027-03-08)
        const dateRes = await world.runSandboxed("date", ["+%Y-%m-%d"]);
        expect(dateRes.ok).toBe(true);
        expect(dateRes.out.trim()).toBe("2027-03-08");
      } finally {
        await world.close();
      }
    },
  );

  const folders: string[] = [];
  afterAll(() => {
    for (const folder of folders) fs.rmSync(folder, { recursive: true, force: true });
  });
  /** All people use one installation, because it takes a while. */
  let program: ReturnType<typeof install> | undefined;
  function install() {
    const folder = fs.mkdtempSync(join(tmpdir(), "matters-sowuu-test-"));
    folders.push(folder);
    const checkout = inspectSowuuCheckout(REPO_ROOT);
    return { checkout, installedSowuu: installSowuuCli(checkout, folder) };
  }

  for (const name of listPeople()) {
    it.skipIf(!canTakeOverFolders)(
      `places every plain-home file of ${name} in the Sowuu home with the same folder and filename, plus real sessions and history`,
      { timeout: 180_000 },
      async (ctx) => {
        const loaded = await loadPerson(name);
        const needsPersonalSources = loaded.fixture.revisions.some((stage) =>
          stage.files.some(
            (file) => file.plainPath === null && file.sowuuPath.startsWith("personal-source/"),
          ),
        );
        if (needsPersonalSources && !hasPersonalSources) {
          ctx.skip("This person's Sowuu world needs the built-in personal-sources extension.");
        }
        const { checkout, installedSowuu } = (program ??= install());
        const plain = new MatterWorld({ fixture: loaded.fixture, mode: "no-sowuu" });
        const sowuu = new MatterWorld({
          fixture: loaded.fixture,
          mode: "sowuu",
          sowuuCheckout: checkout,
          installedSowuu,
        });
        try {
          await Promise.all([
            plain.init({ fixture: loaded.fixture, mode: "no-sowuu" }),
            sowuu.init({
              fixture: loaded.fixture,
              mode: "sowuu",
              sowuuCheckout: checkout,
              installedSowuu,
            }),
          ]);

          const normalizeText = (text: string, world: MatterWorld): string => {
            let out = text.replaceAll(world.id, "<WORLD>");
            if (world.web.port > 0) out = out.replaceAll(world.web.baseUrl, "<WEB>");
            return out;
          };

          // Every file in the plain home must exist in the Sowuu home under the same folder with the same filename.
          const skip = new Set([".claude/CLAUDE.md", ".codex/AGENTS.md", ".gitconfig"]);
          const plainFiles = walkFilesFollowingLinks(plain.home).filter((rel) => !skip.has(rel));
          const serviceItems = loaded.fixture.services.reduce(
            (sum, svc) =>
              sum + Object.values(svc.collections).reduce((acc, items) => acc + items.length, 0),
            0,
          );
          expect(plainFiles.length + serviceItems).toBeGreaterThan(300);

          for (const rel of plainFiles) {
            const sowuuRel = rel.replaceAll(plain.id, sowuu.id);
            const plainFull = join(plain.home, rel);
            const sowuuFull = join(sowuu.home, sowuuRel);
            expect(fs.existsSync(sowuuFull), `${name}: missing ${sowuuRel} in Sowuu home`).toBe(
              true,
            );
            expect(normalizeText(fs.readFileSync(sowuuFull, "utf8"), sowuu)).toBe(
              normalizeText(fs.readFileSync(plainFull, "utf8"), plain),
            );

            // Taken-over user folders must also live physically inside ~/sowuu/personal/note/<folder>/ with unchanged paths.
            const topDir = rel.split("/")[0]!;
            if (!topDir.startsWith(".") && topDir !== "code") {
              const rest = rel.slice(topDir.length + 1);
              const insideSowuu = join(
                sowuu.home,
                "sowuu/personal/note",
                topDir.toLowerCase(),
                rest,
              );
              expect(
                fs.existsSync(insideSowuu),
                `${name}: missing ${insideSowuu} inside Sowuu context dir`,
              ).toBe(true);
            }
          }

          // Setup web fetches must not leak into agent web request logs.
          expect(sowuu.web.requests).toHaveLength(0);

          // Real Sowuu collectors, search, and per-file history must work.
          if (name === "chiara") {
            const hist = await sowuu.runSandboxed("sowuu", [
              "history",
              join(sowuu.home, "sowuu/personal/note/appunti/foglio-lavori-2027.md"),
            ]);
            expect(hist.ok, hist.err).toBe(true);
            expect(hist.out).toContain("2027");
            const versions = hist.out.split("\n").filter((line) => /\b(added|changed),/.test(line));
            expect(versions.length).toBeGreaterThanOrEqual(3);

            const found = await sowuu.runSandboxed("sowuu", ["search", "lavabo"]);
            expect(found.ok, found.err).toBe(true);
            expect(found.out).toContain("foglio-lavori-2027.md");
          } else if (name === "xiaoyun") {
            const allergy = await sowuu.runSandboxed("sowuu", ["search", "青霉素"]);
            expect(allergy.ok, allergy.err).toBe(true);
            expect(allergy.out).toContain("手机相册文字/IMG_4821.txt");

            const delirium = await sowuu.runSandboxed("sowuu", ["search", "谵妄"]);
            expect(delirium.ok, delirium.err).toBe(true);
            expect(delirium.out).toContain("agent-session/claude-code");

            const referral = await sowuu.runSandboxed("sowuu", ["search", "转介单"]);
            expect(referral.ok, referral.err).toBe(true);
            expect(referral.out).toContain("personal-source/hospital-discharge-guide");
          } else if (name === "devon") {
            const kimiHit = await sowuu.runSandboxed("sowuu", ["search", "settlementLedger"]);
            expect(kimiHit.ok, kimiHit.err).toBe(true);
            expect(kimiHit.out).toContain("agent-session/kimi-code");

            const codexHit = await sowuu.runSandboxed("sowuu", ["search", "Zone-A"]);
            expect(codexHit.ok, codexHit.err).toBe(true);
            expect(codexHit.out).toContain("agent-session/codex");

            const specHit = await sowuu.runSandboxed("sowuu", ["search", "payout.reversed"]);
            expect(specHit.ok, specHit.err).toBe(true);
            expect(specHit.out).toContain("personal-source/docs-doc-104");
          } else if (name === "haruka") {
            const jpHit = await sowuu.runSandboxed("sowuu", ["search", "ヴァンヌーボ"]);
            expect(jpHit.ok, jpHit.err).toBe(true);
            expect(jpHit.out).toContain("agent-session/claude-code");

            const enHit = await sowuu.runSandboxed("sowuu", ["search", "4902.90.20"]);
            expect(enHit.ok, enHit.err).toBe(true);
            expect(enHit.out).toContain("agent-session/codex");

            const kimiHit = await sowuu.runSandboxed("sowuu", ["search", "KS-03-UK-09"]);
            expect(kimiHit.ok, kimiHit.err).toBe(true);
            expect(kimiHit.out).toContain("agent-session/kimi-code");
          } else if (name === "katrin") {
            const martinHit = await sowuu.runSandboxed("sowuu", ["search", "Basssaite"]);
            expect(martinHit.ok, martinHit.err).toBe(true);
            expect(martinHit.out).toContain("Klavier-Wartung-Notiz.md");

            const katrinHit = await sowuu.runSandboxed("sowuu", ["search", "kommissarisch"]);
            expect(katrinHit.ok, katrinHit.err).toBe(true);
            expect(katrinHit.out).toContain("Uebergabe-Notizen-Woche1.md");
          }
        } finally {
          await Promise.all([plain.close(), sowuu.close()]);
        }
      },
    );
  }
});
