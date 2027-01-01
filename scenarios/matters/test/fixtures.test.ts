import { describe, expect, it } from "vite-plus/test";
import { listPeople, loadPerson, validateLoadedPerson } from "../src/fixtures.ts";
import { LocalWebServer } from "../src/webserver.ts";
import { MatterWorld } from "../src/world.ts";

describe("matters people fixtures", () => {
  it("loads and validates all three people with clean truth lists and 300-600 noise items", async () => {
    const names = listPeople();
    expect(names).toEqual(["chiara", "devon", "xiaoyun"]);

    for (const name of names) {
      const loaded = await loadPerson(name);
      const errors = validateLoadedPerson(loaded);
      expect(errors, `${name}: ${errors.join("; ")}`).toEqual([]);
      expect(loaded.truth.requests).toHaveLength(4);
      expect(loaded.fixture.noiseCount).toBeGreaterThanOrEqual(300);
      expect(loaded.fixture.noiseCount).toBeLessThanOrEqual(600);
    }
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

  it("builds isolated plain worlds with repos, CLI services, and sandboxed local HTTP", async () => {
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

      // Clock reports story date (2027-03-08)
      const dateRes = await world.runSandboxed("date", ["+%Y-%m-%d"]);
      expect(dateRes.ok).toBe(true);
      expect(dateRes.out.trim()).toBe("2027-03-08");
    } finally {
      await world.close();
    }
  });
});
