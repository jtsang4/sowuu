import { once } from "node:events";
import * as fs from "node:fs";
import * as net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, onTestFinished, test } from "vite-plus/test";
import { Extension } from "../src/extensions/extension.ts";
import { readPackage } from "../src/extensions/manifest.ts";
import type { HostApi } from "../src/extensions/protocol.ts";

const clean: string[] = [];
const running: Extension[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map((ext) => ext.stop()));
  for (const dir of clean.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const silentHost: HostApi = {
  log: () => {},
  notify: () => {},
  localDir: () => "",
  secret: () => undefined,
  setting: () => undefined,
  list: () => [],
  read: () => null,
  search: () => [],
  changesSince: () => ({
    changes: [],
    collected: [],
    rest: [],
    same: 0,
    mark: "",
    since: "",
  }),
};

function makeExt(code: string, name = "test-ext"): { ext: Extension; dir: string } {
  const dir = fs.mkdtempSync(join(tmpdir(), "sowuu-ext-hook-"));
  const buildDir = join(dir, "build");
  clean.push(dir);
  fs.writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      name,
      version: "1.0.0",
      type: "module",
      sowuu: { title: "Test extractor", api: 1, owns: [], collector: "collector.ts" },
    }),
  );
  fs.writeFileSync(join(dir, "collector.ts"), code);
  const ext = new Extension({
    package: readPackage(dir),
    dir,
    buildDir,
    device: { id: "dev-1", name: "Test", slug: "test" },
    host: silentHost,
  });
  running.push(ext);
  return { ext, dir };
}

test("extractor registers extensions and methods, extracts pages, and validates output", async () => {
  const { ext, dir } = makeExt(`
    import { readFileSync } from "node:fs";
    import { defineCollector } from "@sowuu/sdk";
    export default defineCollector((ctx) => {
      ctx.extractor({
        id: "demo",
        title: "Demo reader",
        extensions: [".demo", ".pic"],
        methods: ["text", "recognised"],
        version: "2",
        async extract({ path, name }) {
          const raw = readFileSync(path, "utf8");
          if (raw === "BAD_SHAPE") return { status: "ok" };
          if (raw === "LOCKED") return { status: "password-protected", reason: "Encrypted" };
          if (raw === "EMPTY") return { status: "empty" };
          if (name.endsWith(".pic"))
            return { status: "ok", pages: [{ page: 1, method: "recognised", text: raw }] };
          return { status: "ok", pages: [{ page: 1, method: "text", text: raw }] };
        },
      });
    });
  `);
  const offers = await ext.describe();
  expect(offers.extractors).toEqual([
    {
      id: "demo",
      title: "Demo reader",
      extensions: [".demo", ".pic"],
      methods: ["text", "recognised"],
      version: "2",
    },
  ]);

  const f1 = join(dir, "a.demo");
  fs.writeFileSync(f1, "Exact contract clause 42");
  expect(await ext.extract({ extractor: "demo", path: f1, name: "a.demo", size: 24 })).toEqual({
    status: "ok",
    pages: [{ page: 1, method: "text", text: "Exact contract clause 42" }],
  });

  const f2 = join(dir, "b.pic");
  fs.writeFileSync(f2, "347,00 EUR");
  expect(await ext.extract({ extractor: "demo", path: f2, name: "b.pic", size: 10 })).toEqual({
    status: "ok",
    pages: [{ page: 1, method: "recognised", text: "347,00 EUR" }],
  });

  fs.writeFileSync(f1, "LOCKED");
  expect(await ext.extract({ extractor: "demo", path: f1, name: "a.demo", size: 6 })).toEqual({
    status: "password-protected",
    reason: "Encrypted",
  });

  fs.writeFileSync(f1, "EMPTY");
  expect(await ext.extract({ extractor: "demo", path: f1, name: "a.demo", size: 5 })).toEqual({
    status: "empty",
  });

  fs.writeFileSync(f1, "BAD_SHAPE");
  await expect(
    ext.extract({ extractor: "demo", path: f1, name: "a.demo", size: 9 }),
  ).rejects.toThrow(/returned something wrong/);
});

test("extractor rejects malformed extension names during describe", async () => {
  const { ext } = makeExt(`
    import { defineCollector } from "@sowuu/sdk";
    export default defineCollector((ctx) => {
      ctx.extractor({
        id: "bad",
        title: "Bad",
        extensions: ["pdf"],
        async extract() { return { status: "empty" }; },
      });
    });
  `);
  await expect(ext.describe()).rejects.toThrow(/leading dot/);
});

test("extractor worker blocks network, caps heap memory, recycles after 10 calls, and recovers from timeouts", async () => {
  const { ext, dir } = makeExt(`
    import { readFileSync } from "node:fs";
    import net from "node:net";
    import dns from "node:dns";
    import v8 from "node:v8";
    import { defineCollector } from "@sowuu/sdk";
    export default defineCollector((ctx) => {
      ctx.extractor({
        id: "probe",
        title: "Probe",
        extensions: [".probe"],
        async extract({ path }) {
          const mode = readFileSync(path, "utf8");
          if (mode === "hang") {
            await new Promise(() => {});
          }
          if (mode === "net") {
            const results = [];
            try { await fetch("https://example.com"); results.push("fetch:ok"); } catch { results.push("fetch:blocked"); }
            try { net.connect({ host: "1.1.1.1", port: 80 }); results.push("net:ok"); } catch { results.push("net:blocked"); }
            try { await dns.promises.lookup("example.com"); results.push("dns:ok"); } catch { results.push("dns:blocked"); }
            const heapMB = Math.round(v8.getHeapStatistics().heap_size_limit / 1048576);
            return { status: "ok", pages: [{ page: 1, method: "text", text: results.join(",") + "|heap=" + heapMB }] };
          }
          return { status: "ok", pages: [{ page: 1, method: "text", text: String(process.pid) }] };
        },
      });
    });
  `);
  await ext.describe();
  const file = join(dir, "x.probe");

  fs.writeFileSync(file, "net");
  const netRes = await ext.extract({ extractor: "probe", path: file, name: "x.probe", size: 3 });
  expect(netRes.status).toBe("ok");
  if (netRes.status === "ok") {
    const txt = netRes.pages[0]!.text;
    expect(txt).toContain("fetch:blocked");
    expect(txt).toContain("net:blocked");
    expect(txt).toContain("dns:blocked");
    const heapMB = Number(/heap=(\d+)/.exec(txt)![1]);
    expect(heapMB).toBeLessThan(700);
  }

  // After 10 calls total (1 above + 9 below), the worker recycles so call 11 gets a new PID.
  fs.writeFileSync(file, "pid");
  const pids = new Set<string>();
  for (let i = 0; i < 9; i++) {
    const r = await ext.extract({ extractor: "probe", path: file, name: "x.probe", size: 3 });
    if (r.status === "ok") pids.add(r.pages[0]!.text);
  }
  expect(pids.size).toBe(1);
  const firstPid = [...pids][0]!;
  const afterRecycle = await ext.extract({
    extractor: "probe",
    path: file,
    name: "x.probe",
    size: 3,
  });
  expect(afterRecycle.status).toBe("ok");
  if (afterRecycle.status === "ok") expect(afterRecycle.pages[0]!.text).not.toBe(firstPid);

  // Timeout kills the stuck worker and a later call succeeds in a fresh process.
  fs.writeFileSync(file, "hang");
  await expect(
    ext.extract({ extractor: "probe", path: file, name: "x.probe", size: 4 }, { timeout: 250 }),
  ).rejects.toThrow();

  fs.writeFileSync(file, "pid");
  const recovered = await ext.extract({ extractor: "probe", path: file, name: "x.probe", size: 3 });
  expect(recovered.status).toBe("ok");

  // stopAutomatic() cancels an in-flight extraction cleanly (as sowuu pause does).
  fs.writeFileSync(file, "hang");
  const inFlight = ext.extract(
    { extractor: "probe", path: file, name: "x.probe", size: 4 },
    { inBackground: true },
  );
  await new Promise((r) => setTimeout(r, 80));
  await ext.stopAutomatic();
  await expect(inFlight).rejects.toThrow();
});

test.runIf(process.platform === "darwin")(
  "macOS keeps the worker and its programs from the network, from writing, and from all of the memory",
  async () => {
    const server = net.createServer().listen(0, "127.0.0.1");
    onTestFinished(() => void server.close());
    await once(server, "listening");
    const { port } = server.address() as net.AddressInfo;
    const { ext, dir } = makeExt(`
      import { execFileSync } from "node:child_process";
      import { writeFileSync } from "node:fs";
      import { homedir } from "node:os";
      import { join } from "node:path";
      import { defineCollector } from "@sowuu/sdk";
      const attempt = (work) => { try { work(); return "done"; } catch { return "refused"; } };
      export default defineCollector((ctx) => {
        ctx.extractor({
          id: "probe",
          title: "Probe",
          extensions: [".probe"],
          async extract({ name }) {
            if (name === "memory") {
              const all = [];
              for (let i = 0; i < 60; i++) all.push(Buffer.alloc(50e6, 1));
              return { status: "empty" };
            }
            const target = join(${JSON.stringify(import.meta.dirname)}, "written-by-a-test.txt");
            const text = [
              attempt(() => writeFileSync(target, "x")),
              attempt(() => execFileSync("/usr/bin/touch", [target])),
              attempt(() => execFileSync("/usr/bin/nc", ["-z", "-w", "1", "127.0.0.1", "${port}"])),
              attempt(() => writeFileSync(join(process.env.TMPDIR ?? "/tmp", "sowuu-probe-" + process.pid), "x")),
            ].join(" ");
            return { status: "ok", pages: [{ page: 1, method: "text", text }] };
          },
        });
      });
    `);
    const call = { extractor: "probe", path: join(dir, "x.probe"), size: 1 };
    // Within another sandbox, as some agents run tests in, there is no second one.
    const result = await ext.extract({ ...call, name: "rights" });
    expect(result).toMatchObject({ pages: [{ text: "refused refused refused done" }] });
    await expect(ext.extract({ ...call, name: "memory" })).rejects.toThrow(/stopped/);
  },
);
