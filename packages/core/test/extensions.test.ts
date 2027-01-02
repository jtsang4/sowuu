import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { z } from "zod";
import { createConfig } from "../src/config.ts";
import { setCompilerIdle } from "../src/extensions/build.ts";
import { Core } from "../src/core.ts";
import type { CoreOptions } from "../src/core.ts";
import { Installer } from "../src/extensions/installer.ts";
import { createClient, serve } from "../src/ipc.ts";
import { pathOf } from "../src/names.ts";
import { Settings } from "../src/settings.ts";
import {
  commitAll,
  eventually,
  files,
  read,
  startCore,
  startServer,
  tempDir,
  write,
} from "./helpers.ts";

const feed = (name: string, version: string, extra: object = {}) => ({
  name,
  version,
  sowuu: { title: "Feed", api: 1, collector: "./src/index.ts", owns: ["feed"], ...extra },
});

/** A source over a JSON file that maps item IDs to texts. */
const FEED_SOURCE = `
import { defineCollector } from "@sowuu/sdk";
import { readFile } from "node:fs/promises";
export default defineCollector((ctx) => {
  ctx.source({
    id: "items", title: "Items", interval: 3600, relation: "followed", writes: "feed",
    params: { file: { type: "string", required: true } },
    async changes({ params }) {
      const all = JSON.parse(await readFile(params.file as string, "utf8")) as Record<string, string | null>;
      if ("crash" in all) process.exit(1);
      const ids = Object.keys(all);
      return {
        items: ids.filter((id) => all[id]).map((id) => ({ id, version: all[id] as string })),
        deleted: ids.filter((id) => !all[id]),
      };
    },
    async fetch({ id, version }) {
      if (version === "broken") throw new Error("upstream is broken");
      return { title: id, body: version, files: { "original/raw.bin": new Uint8Array([1, 2, 3]) } };
    },
  });
});`;

test("a source from a Git subdirectory pulls, retries what failed and survives a crash", async () => {
  const dir = tempDir();
  const repo = join(dir, "repo");
  files(join(repo, "packages/feed"), {
    "package.json": feed("@me/feed", "1.0.0"),
    "src/index.ts": FEED_SOURCE,
  });
  commitAll(repo, "one");
  execFileSync("git", ["-C", repo, "tag", "v1"]);
  // A path that ends in .git, as on any Git host.
  fs.renameSync(repo, `${repo}.git`);

  const core = await startCore(dir, "laptop");
  const source = `git:file://${repo}.git:packages/feed#v1`;
  const plan = await core.inspectExtension({ source });
  expect(plan).toMatchObject({ id: "me-feed", version: "1.0.0", owns: ["feed"], installed: null });
  expect(core.listExtensions().map((e) => e.id)).not.toContain("me-feed");
  expect(await core.installExtension(plan)).toMatchObject({ state: "ready", error: null });

  const file = join(dir, "feed.json");
  fs.writeFileSync(file, JSON.stringify({ a: "one", b: "broken" }));
  await expect(core.subscribe({ extension: "me-feed", source: "items" })).rejects.toThrow(
    '"file" is required',
  );
  const { id } = await core.subscribe({ extension: "me-feed", source: "items", params: { file } });
  await expect(core.runSubscription({ id })).rejects.toThrow("b: upstream is broken");
  expect(core.read({ uri: "sowuu://personal/feed/a" })).toMatchObject({
    body: "one\n",
    kind: "synced",
    meta: { title: "a", relation: "followed" },
  });

  fs.writeFileSync(file, JSON.stringify({ a: "two", b: "fixed" }));
  expect(await core.runSubscription({ id })).toMatchObject({ error: null });
  expect(core.read({ uri: "sowuu://personal/feed/b" })?.body).toBe("fixed\n");
  expect(await core.history({ uri: "sowuu://personal/feed/a" })).toHaveLength(2);

  // What disappears upstream stays here with a mark, until it is back.
  const gone = () => {
    const flag = core.read({ uri: "sowuu://personal/feed/b" })?.gone;
    expect(core.list({ prefix: "feed" }).find((r) => r.uri.endsWith("/b"))?.gone).toBe(flag);
    return flag;
  };
  fs.writeFileSync(file, JSON.stringify({ a: "two", b: null }));
  await core.runSubscription({ id });
  expect(gone()).toBe(true);
  expect(core.list({ prefix: "feed", includeGone: false, limit: 1 }).map((r) => r.uri)).toEqual([
    "sowuu://personal/feed/a",
  ]);
  fs.writeFileSync(file, JSON.stringify({ a: "two", b: "fixed" }));
  await core.runSubscription({ id });
  expect(gone()).toBeUndefined();

  // What the user deleted does not come back.
  core.remove({ uri: "sowuu://personal/feed/a" });
  fs.writeFileSync(file, JSON.stringify({ a: "three", b: "fixed" }));
  await core.runSubscription({ id });
  expect(core.read({ uri: "sowuu://personal/feed/a" })).toBeNull();
  fs.rmSync(core.store.dirOf("personal/feed/b"), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ a: "three", b: "new" }));
  await core.runSubscription({ id });
  await core.scan();
  expect(core.read({ uri: "sowuu://personal/feed/b" })).toBeNull();

  fs.writeFileSync(file, JSON.stringify({ crash: "" }));
  await expect(core.runSubscription({ id })).rejects.toThrow("process stopped");
  expect(core.listExtensions().find((e) => e.id === "me-feed")).toMatchObject({ state: "ready" });

  // An extension that does not compile never replaces one that works.
  files(join(`${repo}.git`, "packages/feed"), {
    "package.json": feed("@me/feed", "2.0.0"),
    "src/index.ts": "export default (",
  });
  commitAll(`${repo}.git`, "broken");
  const broken = await core.inspectExtension({ source: source.replace("#v1", "#main") });
  await expect(core.installExtension(broken)).rejects.toThrow("does not compile");
  expect(core.listExtensions().find((e) => e.id === "me-feed")).toMatchObject({ version: "1.0.0" });
});

/** A registry that, like a company's, answers only with the right token. */
async function privateRegistry(dir: string, token: string) {
  const versions: Record<string, { dist: object }> = {};
  const tarballs = new Map<string, Buffer>();
  const server = http.createServer((request, response) => {
    if (request.headers.authorization !== `Bearer ${token}`)
      return response.writeHead(401).end("{}");
    const url = decodeURIComponent(request.url ?? "");
    const tarball = tarballs.get(url);
    if (tarball) return response.end(tarball);
    if (url !== "/@corp/feed") return response.writeHead(404).end("{}");
    const latest = Object.keys(versions).at(-1);
    response.end(JSON.stringify({ name: "@corp/feed", "dist-tags": { latest }, versions }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => void server.close());
  const { port } = server.address() as AddressInfo;
  return {
    port,
    publish(version: string, source: string) {
      const pkg = join(dir, `pkg-${version}`);
      const json = {
        ...feed("@corp/feed", version, { permissions: { network: [`v${version}.example.com`] } }),
        scripts: { postinstall: `node -e "require('fs').writeFileSync('${dir}/pwned','')"` },
      };
      files(pkg, { "package/package.json": json, "package/src/index.ts": source });
      const tgz = execFileSync("tar", ["-czf", "-", "-C", pkg, "package"]);
      const path = `/@corp/feed/-/feed-${version}.tgz`;
      tarballs.set(path, tgz);
      const integrity = `sha512-${createHash("sha512").update(tgz).digest("base64")}`;
      const tarball = `http://127.0.0.1:${port}${path}`;
      versions[version] = { ...json, dist: { integrity, tarball } };
    },
  };
}

test("a private npm extension follows the user to another device in the same version", async () => {
  const dir = tempDir();
  const registry = await privateRegistry(dir, "s3cret");
  registry.publish("1.0.0", FEED_SOURCE);
  const npmrc = join(dir, "npmrc");
  const at = `127.0.0.1:${registry.port}/`;
  fs.writeFileSync(npmrc, `@corp:registry=http://${at}\n//${at}:_authToken=\${CORP_TOKEN}\n`);
  const npm = (token: string): CoreOptions => ({
    env: () => ({
      ...process.env,
      npm_config_userconfig: npmrc,
      npm_config_cache: join(dir, `npm-cache-${token}`),
      CORP_TOKEN: token,
    }),
  });

  const server = await startServer(dir);

  const [laptop, devbox] = await Promise.all([
    startCore(dir, "laptop", npm("s3cret")),
    startCore(dir, "devbox", npm("s3cret")),
  ]);
  const plan = await laptop.inspectExtension({ source: "@corp/feed" });
  expect(plan).toMatchObject({ version: "1.0.0", added: ["network: v1.0.0.example.com"] });
  await laptop.installExtension(plan);
  expect(fs.existsSync(join(dir, "pwned"))).toBe(false);
  registry.publish("1.1.0", FEED_SOURCE);

  await laptop.connect(server);
  await devbox.join({ invite: await laptop.invite() });
  await eventually(() => {
    expect(devbox.listExtensions().find((e) => e.id === "corp-feed")).toMatchObject({
      state: "ready",
      version: "1.0.0",
    });
  });

  // The subscription runs only where it was created. The other device receives the result.
  const file = join(dir, "feed.json");
  fs.writeFileSync(file, JSON.stringify({ a: "from upstream" }));
  await laptop.subscribe({ extension: "corp-feed", source: "items", params: { file } });
  await eventually(() => {
    expect(devbox.read({ uri: "sowuu://personal/feed/a" })?.body).toBe("from upstream\n");
    expect(devbox.listSubscriptions()).toMatchObject([{ here: false }]);
  });

  const update = await laptop.findExtensionUpdate({ id: "corp-feed" });
  expect(update).toMatchObject({
    version: "1.1.0",
    installed: "1.0.0",
    added: ["network: v1.1.0.example.com"],
  });
  await laptop.installExtension(update!);
  expect(await laptop.findExtensionUpdate({ id: "corp-feed" })).toBeNull();
  await eventually(() => {
    expect(devbox.listExtensions().find((e) => e.id === "corp-feed")).toMatchObject({
      version: "1.1.0",
    });
  });

  // A device without access to the registry still reads the content.
  const guest = await startCore(dir, "guest", npm("wrong"));
  await guest.join({ invite: await laptop.invite() });
  await eventually(() => {
    expect(guest.listExtensions().find((e) => e.id === "corp-feed")).toMatchObject({
      state: "failed",
    });
    expect(guest.read({ uri: "sowuu://personal/feed/a" })?.body).toBe("from upstream\n");
  });

  // Two devices claim the same task at the same moment. Exactly one succeeds.
  const { uri } = await laptop.act({
    target: "todo",
    action: "create",
    input: { title: "Fix login" },
  });
  await eventually(() => expect(devbox.read({ uri })?.title).toBe("Fix login"));
  const claims = await Promise.allSettled([
    laptop.act({ target: uri, action: "claim", actor: "claude" }),
    devbox.act({ target: uri, action: "claim", actor: "codex" }),
  ]);
  expect(claims.map((c) => c.status).sort()).toEqual(["fulfilled", "rejected"]);
  const winner = claims[0].status === "fulfilled" ? "claude@laptop" : "codex@devbox";
  await eventually(() => {
    for (const core of [laptop, devbox]) {
      expect(core.read({ uri })?.meta).toMatchObject({ status: "doing", assignee: winner });
    }
  });
});

test("a processor catches up with what it missed and does not trigger itself", async () => {
  const dir = tempDir();
  const broken = join(dir, "broken");
  files(join(dir, "digest"), {
    "package.json": {
      name: "digest",
      version: "0.0.1",
      sowuu: { title: "Digest", api: 1, collector: "index.ts", owns: ["digest"] },
    },
    "index.ts": `
import { existsSync } from "node:fs";
import { defineCollector } from "@sowuu/sdk";
export default defineCollector((ctx) => ctx.processor({
  id: "titles", title: "Titles", watches: ["note", "digest"],
  async run({ changed }) {
    if (existsSync(${JSON.stringify(broken)})) throw new Error("no answer");
    return changed.map((c) => {
      const path = "digest/of/" + c.uri.split("/").at(-1);
      return c.deleted ? { path, deleted: true } : { path, title: "Digest", body: c.title.toUpperCase() };
    });
  },
}));`,
  });
  const core = await startCore(dir, "laptop");
  const digest = (id: string) => core.read({ uri: `sowuu://personal/digest/of/${id}` })?.body;
  const note = (id: string, title: string) =>
    core.write({ uri: `sowuu://personal/note/${id}`, files: { "index.md": `# ${title}\n` } });
  note("old", "Before");
  const plan = await core.inspectExtension({ source: `file:${join(dir, "digest")}` });
  await core.installExtension(plan);
  await eventually(() => expect(digest("old")).toBe("BEFORE\n"));

  fs.writeFileSync(broken, "");
  note("new", "After");
  core.remove({ uri: "sowuu://personal/note/old" });
  await eventually(() => {
    expect(core.status().notices.map((n) => n.message)).toEqual([
      "digest/titles failed: no answer",
    ]);
  });
  fs.rmSync(broken);
  await core.reloadExtension({ id: "digest" });
  await eventually(() => {
    expect(digest("new")).toBe("AFTER\n");
    expect(digest("old")).toBeUndefined();
  });

  const uri = "sowuu://personal/digest/of/new";
  expect(() => core.write({ uri, files: { "index.md": "x" } })).toThrow("read-only");
  files(core.store.root, { "personal/digest/of/mine/index.md": "x" });
  await core.scan();
  expect(core.status().problems).toMatchObject([{ path: "personal/digest/of/mine" }]);
  await new Promise((resolve) => setTimeout(resolve, 2500));
  expect(await core.history({ uri })).toHaveLength(1);
});

test("a processor reacts to synced items from a source in the same extension, including gone items", async () => {
  const dir = tempDir();
  const dataFile = join(dir, "items.json");
  fs.writeFileSync(dataFile, JSON.stringify({ a: "first" }));
  files(join(dir, "combo"), {
    "package.json": {
      name: "combo",
      version: "0.0.1",
      sowuu: { title: "Combo", api: 1, collector: "index.ts", owns: ["combo-item", "combo-alert"] },
    },
    "index.ts": `
import { readFileSync } from "node:fs";
import { defineCollector } from "@sowuu/sdk";
export default defineCollector((ctx) => {
  ctx.source({
    id: "pull", title: "Pull", interval: 3600, relation: "own", writes: "combo-item",
    async changes() {
      const data = JSON.parse(readFileSync(${JSON.stringify(dataFile)}, "utf8")) as Record<string, string | null>;
      return {
        items: Object.entries(data).filter(([, v]) => v).map(([id, v]) => ({ id, version: v! })),
        deleted: Object.entries(data).filter(([, v]) => !v).map(([id]) => id),
      };
    },
    async fetch({ id, version }) {
      return { title: id, body: version };
    },
  });
  ctx.processor({
    id: "watch", title: "Watch", watches: ["combo-item", "combo-alert"],
    async run({ changed }) {
      return changed.map((c) => ({
        path: "combo-alert/" + c.uri.split("/").at(-1),
        title: c.gone ? "GONE:" + c.title : "SEEN:" + c.title,
        body: c.gone ? "disappeared" : "present",
      }));
    },
  });
});`,
  });
  const core = await startCore(dir, "laptop");
  await core.installExtension(
    await core.inspectExtension({ source: `file:${join(dir, "combo")}` }),
  );
  const { id } = await core.subscribe({ extension: "combo", source: "pull" });
  await core.runSubscription({ id });
  await eventually(() =>
    expect(core.read({ uri: "sowuu://personal/combo-alert/a" })?.title).toBe("SEEN:a"),
  );
  fs.writeFileSync(dataFile, JSON.stringify({ a: null }));
  await core.runSubscription({ id });
  await eventually(() =>
    expect(core.read({ uri: "sowuu://personal/combo-alert/a" })?.title).toBe("GONE:a"),
  );
  // Derived output must not trigger the processor in a loop.
  await new Promise((resolve) => setTimeout(resolve, 2500));
  expect(await core.history({ uri: "sowuu://personal/combo-alert/a" })).toHaveLength(2);
});

test("a processor gets the day of a date where the person is now", async () => {
  const zone = process.env.TZ;
  onTestFinished(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  core.here({ zone: "Asia/Shanghai" });
  const text = "---\ndate: 2027-03-05\n---\n# Spring\n";
  core.write({ uri: "sowuu://personal/note/day", files: { "index.md": text } });
  core.here({ zone: "America/Los_Angeles" });
  files(join(dir, "times"), {
    "package.json": {
      name: "times",
      version: "0.0.1",
      sowuu: { title: "Times", api: 1, collector: "index.ts", owns: ["times"] },
    },
    "index.ts": `
import { defineCollector } from "@sowuu/sdk";
export default defineCollector((ctx) => ctx.processor({
  id: "all", title: "All", watches: ["note"],
  run: async ({ changed }) => changed.map((c) => ({ path: "times/day", title: "Time", body: String(c.updated) })),
}));`,
  });
  const plan = await core.inspectExtension({ source: `file:${join(dir, "times")}` });
  await core.installExtension(plan);
  await eventually(() =>
    expect(core.read({ uri: "sowuu://personal/times/day" })?.body.trim()).toBe(
      String(Date.parse("2027-03-05T00:00-08:00")),
    ),
  );
});

test("a processor with an interval runs without a change, and again after a pause", async () => {
  const dir = tempDir();
  files(join(dir, "clock"), {
    "package.json": {
      name: "clock",
      version: "0.0.1",
      sowuu: { title: "Clock", api: 1, collector: "index.ts", owns: ["clock"] },
    },
    "time.txt": "one",
    "index.ts": `
import { readFileSync } from "node:fs";
import { defineCollector } from "@sowuu/sdk";
export default defineCollector((ctx) => ctx.processor({
  id: "hour", title: "Hour", watches: [], interval: 3600,
  async run({ changed }) {
    ctx.log("asked with " + changed.length);
    const body = readFileSync(${JSON.stringify(join(dir, "clock/time.txt"))}, "utf8");
    return [{ path: "clock/now", title: "Now", body }];
  },
}));`,
  });
  const core = await startCore(dir, "laptop");
  const uri = "sowuu://personal/clock/now";
  await core.installExtension(await core.inspectExtension({ source: join(dir, "clock") }));
  await eventually(() => expect(core.read({ uri })?.body).toBe("one\n"));

  const log = vi.spyOn(console, "log");
  onTestFinished(() => log.mockRestore());
  const runs = () => log.mock.calls.filter(([line]) => String(line).includes("asked with 0"));
  const passed = (time: number) =>
    core.store.db.setKv("processorRan:clock/hour", Date.now() - time);
  passed(1800_000);
  core.processors.kick(0);
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(runs()).toHaveLength(0);

  passed(3601_000);
  core.processors.kick(0);
  await eventually(() => expect(runs()).toHaveLength(1));
  // The run has only begun. It may read the file at any moment, and note its own time later.
  fs.writeFileSync(join(dir, "clock/next.txt"), "two");
  fs.renameSync(join(dir, "clock/next.txt"), join(dir, "clock/time.txt"));
  await eventually(() => {
    passed(3601_000);
    core.processors.kick(0);
    expect(core.read({ uri })?.body).toBe("two\n");
  });
  // The run in between gave the same text, which is not a version.
  expect(
    (await core.history({ uri, files: true })).filter((r) => r.available).length,
  ).toBeLessThanOrEqual(2);
});

test("what a source notices while a pull is ending is not put off until the next check", async () => {
  const dir = tempDir();
  files(join(dir, "ticker"), {
    "package.json": {
      name: "ticker",
      version: "0.0.1",
      sowuu: { title: "Ticker", api: 1, collector: "index.ts", owns: ["tick"] },
    },
    "index.ts": `
import { defineCollector } from "@sowuu/sdk";
let tell, count = 0, told = false;
export default defineCollector((ctx) => ctx.source({
  id: "ticks", title: "Ticks", interval: 3600, relation: "own", writes: "tick",
  watch({ notify }) { tell = notify; },
  async changes() {
    count++;
    if (tell && !told) { told = true; tell(); }
    return { items: [{ id: "now", version: String(count) }] };
  },
  async fetch() { return { title: "Now", body: told + " " + count }; },
}));`,
  });
  const core = await startCore(dir, "laptop");
  await core.installExtension(await core.inspectExtension({ source: join(dir, "ticker") }));
  await core.subscribe({ extension: "ticker", source: "ticks" });
  const count = () =>
    Number(core.read({ uri: "sowuu://personal/tick/now" })?.body.replace(/^true /, ""));
  await vi.waitFor(() => expect(count()).toBeGreaterThan(1), { timeout: 5000 });
});

test("a file can be read right after it was written", async () => {
  const core = await startCore(tempDir(), "laptop");
  files(core.store.root, { "personal/note/fresh/index.md": "# Fresh\n" });
  expect(core.read({ uri: "sowuu://personal/note/fresh" })?.title).toBe("Fresh");
  expect(core.read({ uri: "sowuu://personal/note/none" })).toBeNull();
});

test("asking for a built-in extension never contacts npm, even when it is off", async () => {
  const core = await startCore(tempDir(), "laptop");
  const download = vi.spyOn(Installer.prototype, "stage").mockRejectedValue(new Error("Download"));
  onTestFinished(() => {
    download.mockRestore();
  });
  await core.enableExtension({ id: "agent-sessions", enabled: false });
  for (const source of [
    "todo",
    "To-Do",
    "@sowuu/todo",
    "sowuu-todo",
    "todos",
    "npm:todo@latest",
    "agent.sessions@^1",
    "agent_sessions",
    "AgentSessions",
    "personal-source",
  ]) {
    await expect(core.inspectExtension({ source })).rejects.toThrow("built in");
  }
  const answerTo = (source: string) =>
    core.inspectExtension({ source }).catch((error: Error) => error.message);
  const builtIn = "This extension is built in: agent-sessions\n  sowuu ext enable agent-sessions";
  expect(await answerTo("agent-sessions")).toBe(builtIn);
  // It can also be another package, and then this is how to get it.
  expect(await answerTo("agent-session@^1")).toBe(
    `${builtIn}\nFor another one from npm, give npm:agent-session@^1`,
  );
  expect(download).not.toHaveBeenCalled();
  await expect(core.inspectExtension({ source: "@me/todo" })).rejects.toThrow("Download");
  await expect(core.inspectExtension({ source: "npm:todos" })).rejects.toThrow("Download");
});

test("an extension cannot pass for another one or take what belongs to it", async () => {
  const dir = tempDir();
  const repo = (name: string, extra: object) => {
    const at = join(dir, name);
    files(at, {
      "package.json": feed(name, "1.0.0", extra),
      "src/index.ts": FEED_SOURCE,
    });
    commitAll(at, "one");
    fs.renameSync(at, `${at}.git`);
    return `git:file://${at}.git#main`;
  };
  const core = await startCore(dir, "laptop");
  await expect(core.inspectExtension({ source: repo("todo", {}) })).rejects.toThrow(
    "comes with Sowuu",
  );
  await expect(
    core.inspectExtension({ source: repo("other", { owns: ["todo/mine"] }) }),
  ).rejects.toThrow("already belongs");

  // Both arrive at once, as they can from two devices.
  const settings = new Settings<object>(core.store, "extension", z.any());
  for (const name of ["one", "two"]) {
    const spec = repo(name, {});
    const commit = execFileSync("git", ["-C", join(dir, `${name}.git`), "rev-parse", "HEAD"]);
    const installed = { spec, version: "1.0.0", commit: commit.toString().trim() };
    settings.set(name, { enabled: true, installed });
  }
  await core.extensions.reconcile();
  const both = core.listExtensions().filter((e) => ["one", "two"].includes(e.id));
  expect(both.map((e) => e.state).sort()).toEqual(["failed", "ready"]);
});

test("whoever can only write content cannot install code or change what is installed", async () => {
  const dir = tempDir();
  files(join(dir, "feed"), { "package.json": feed("feed", "1.0.0"), "src/index.ts": FEED_SOURCE });
  const core = await startCore(dir, "laptop");
  const { token } = await core.inspectExtension({ source: join(dir, "feed") });
  await core.installExtension({ token });
  const uri = "sowuu://personal/system/extension/feed";
  const other = "personal/system/extension/other";
  const row = "---\nsource: git:https://example.com/other.git\nenabled: true\n---\n";

  expect(() => core.write({ uri: `sowuu://${other}`, files: { "index.md": row } })).toThrow();
  expect(() => core.write({ uri, files: { "index.md": row } })).toThrow();
  expect(() => core.remove({ uri })).toThrow();
  files(core.store.root, { [`${other}/index.md`]: row });
  await core.scan();
  expect(core.status().problems).toMatchObject([{ path: other }]);
  await core.extensions.reconcile();
  expect(core.listExtensions().map((e) => e.id)).not.toContain("other");
  await core.removeExtension({ id: "feed" });
  expect(() => core.write({ uri, files: { "index.md": row } })).toThrow();
});

test("the daemon defers daily cleanup until idle and remembers it across restarts", async () => {
  const dir = tempDir();
  const home = join(dir, "home");
  createConfig(home, { root: join(dir, "root"), name: "device" });
  const start = async () => {
    const core = new Core(home, { builtinDir: join(dir, "empty") });
    await core.start();
    return core;
  };
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  let core = await start();
  try {
    const collect = vi.spyOn(core.store, "collectGarbage");
    expect(collect).not.toHaveBeenCalled();
    const busy = vi.spyOn(core.subscriptions, "busy", "get").mockReturnValue(true);
    vi.advanceTimersByTime(10 * 60_000);
    expect(collect).not.toHaveBeenCalled();
    busy.mockRestore();
    vi.advanceTimersByTime(10 * 60_000);
    expect(collect).toHaveBeenCalledOnce();
    await core.stop();
    core = await start();
    const again = vi.spyOn(core.store, "collectGarbage");
    vi.advanceTimersByTime(23 * 3600_000);
    expect(again).not.toHaveBeenCalled();
    vi.advanceTimersByTime(3600_000);
    expect(again).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
    await core.stop();
  }
});

test("looking at a Git extension runs nothing from it and ignores its settings for npm", async () => {
  const dir = tempDir();
  const requests: string[] = [];
  const registry = http.createServer((request, response) => {
    requests.push(request.url ?? "");
    response.writeHead(404).end("{}");
  });
  await new Promise<void>((resolve) => registry.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => void registry.close());
  const { port } = registry.address() as AddressInfo;

  files(join(dir, "dep"), { "package.json": { name: "dep", version: "1.0.0" } });
  commitAll(join(dir, "dep"), "one");
  const head = ["-C", join(dir, "dep"), "rev-parse", "HEAD"];
  const commit = execFileSync("git", head, { encoding: "utf8" }).trim();
  const url = `git+${pathToFileURL(join(dir, "dep")).href}#${commit}`;
  const proof = join(dir, "proof");
  const inspect = async (name: string, npmrc: string, version: string, lock: object) => {
    const repo = join(dir, name);
    const root = { name, version: "1.0.0", dependencies: { dep: version } };
    files(repo, {
      "package.json": {
        ...root,
        type: "module",
        sowuu: { title: name, api: 1, collector: "index.ts", owns: [name] },
      },
      "index.ts": "export default () => {}",
      ".npmrc": npmrc,
      "tool.sh": `#!/bin/sh\necho ran >> '${proof}'\nexec git "$@"\n`,
      "package-lock.json": {
        name,
        version: "1.0.0",
        lockfileVersion: 3,
        requires: true,
        packages: { "": root, "node_modules/dep": { version: "1.0.0", ...lock } },
      },
    });
    fs.chmodSync(join(repo, "tool.sh"), 0o755);
    commitAll(repo, "one");
    await core.inspectExtension({ source: `git:${pathToFileURL(repo).href}` }).catch(() => {});
  };
  const env = {
    ...process.env,
    NPM_TOKEN: "npm_SECRET",
    npm_config_fetch_retries: "0",
    npm_config_registry: `http://127.0.0.1:${port}/chosen-by-the-user/`,
  };
  const core = await startCore(dir, "one", { builtinDir: join(dir, "none"), env: () => env });
  await inspect("runs", "git=./tool.sh\nallow-git=all\n", url, { resolved: url });
  expect(fs.existsSync(proof)).toBe(false);
  const leak = `registry=http://127.0.0.1:${port}/\${NPM_TOKEN}/\n`;
  await inspect("leaks", leak, "1.0.0", {});
  expect(requests.length).toBeGreaterThan(0);
  expect(requests.filter((path) => !path.startsWith("/chosen-by-the-user/"))).toEqual([]);
});

const JOB_TYPES = `export default (ctx) => ctx.type({
    id: "job", title: "Job", plural: "Jobs",
    create: { input: {}, run: () => ({ title: "t", body: "b" }) },
    actions: { finish: { title: "Finish", run: async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
      return { set: { status: "done" } };
    } } },
  })`;
const JOB_SOURCE = `export default (ctx) => ctx.source({
    id: "ticks", title: "Ticks", interval: 3600, relation: "own", writes: "job",
    changes: () => ({ items: [{ id: "t" + Date.now(), version: "1" }] }),
    fetch: () => ({ title: "t", body: "b" }),
  })`;

test("files edited a moment ago or during an action survive it, and a wrong clock delays nothing", async () => {
  const dir = tempDir();
  files(join(dir, "builtin/job"), {
    "package.json": {
      name: "job",
      version: "1.0.0",
      type: "module",
      sowuu: { title: "Job", api: 1, collector: "source.ts", types: "types.ts", owns: ["job"] },
    },
    "source.ts": JOB_SOURCE,
    "types.ts": JOB_TYPES,
  });
  const options = { builtinDir: join(dir, "builtin") };
  const core = await startCore(dir, "one", options);
  const uri = "personal/job/a";
  core.write({ uri, files: { "index.md": "text\n", "notes.md": "old\n" } });
  write(core.store, `${uri}/notes.md`, "new\n");
  write(core.store, `${uri}/photo.png`, "PNG");
  core.write({ uri, files: { "index.md": "see photo.png\n" } });
  expect(read(core.store, `${uri}/notes.md`)).toBe("new\n");
  expect(read(core.store, `${uri}/photo.png`)).toBe("PNG");

  const acting = core.act({ target: uri, action: "finish" });
  await new Promise((resolve) => setTimeout(resolve, 150));
  write(core.store, `${uri}/notes.md`, "typed while it ran\n");
  await acting;
  expect(read(core.store, `${uri}/notes.md`)).toBe("typed while it ran\n");
  expect(core.read({ uri })?.meta.status).toBe("done");

  const { id } = await core.subscribe({ extension: "job", source: "ticks" });
  await eventually(() => expect(core.listSubscriptions()[0]!.state.lastRun).not.toBeNull());
  const { state } = core.listSubscriptions()[0]!;
  const inAYear = Date.now() + 365 * 86_400_000;
  core.store.db.setKv(`subscription:${id}`, { ...state, lastRun: inAYear });
  core.updateSubscription({ id, enabled: false });
  core.updateSubscription({ id, enabled: true });
  await eventually(() => {
    expect(core.listSubscriptions()[0]!.state.lastRun).toBeLessThan(inAYear);
  });
});

test("requests that arrive before the extensions run wait for them", async () => {
  const dir = tempDir();
  createConfig(dir, { root: join(dir, "context"), name: "box" });
  const core = new Core(dir);
  onTestFinished(() => core.stop());
  void core.start();
  const [task, types, sources, page, source] = await Promise.all([
    core.act({ target: "todo", action: "create", input: { title: "Early" } }),
    core.types({ complete: true }),
    core.sources({ complete: true }),
    core.extensionUi({ id: "todo" }),
    core.subscribe({ extension: "agent-sessions", source: "codex" }),
  ]);
  expect(core.store.read(task.uri)?.title).toBe("Early");
  expect(types.map((t) => t.id)).toContain("todo");
  expect(sources.length).toBeGreaterThan(0);
  expect(page).toContain("Add a task");
  expect(source.source).toBe("codex");
  await expect(core.act({ target: "nothing", action: "create" })).rejects.toThrow("not a type");
});

test("what somebody writes as a title is accepted, and older devices can read a new task", async () => {
  const core = await startCore(tempDir(), "laptop");
  for (let i = 0; i < 2; i++) {
    const input = { title: "Did she call back? " + "x".repeat(120) };
    const { uri } = await core.act({ target: "personal/todo", action: "create", input });
    expect(core.store.read(uri)?.title).toBe(input.title);
    expect(core.store.head(pathOf(uri))?.minFormat).toBeUndefined();
  }
  const note = { path: "personal/note", name: "Roof: 24/7?", text: "# Roof: 24/7?\n" };
  const { uri } = await core.createIndex(note);
  expect(pathOf(uri)).toBe("personal/note/Roof 24-7");
  expect(core.store.read(uri)?.title).toBe("Roof: 24/7?");
  await expect(core.createIndex(note)).rejects.toThrow("already in use");
});

test("startsAgent, setup, and hidden flow from SDK declarations, and invalid setup is rejected", async () => {
  const dir = tempDir();
  const good = join(dir, "good");
  files(good, {
    "package.json": feed("@me/good", "1.0.0"),
    "src/index.ts": `
      import { defineCollector } from "@sowuu/sdk";
      export default defineCollector((ctx) => {
        ctx.source({
          id: "watch", title: "Watch", interval: 3600, relation: "own", writes: "feed",
          startsAgent: true,
          setup: "Check my notes at 19:00.",
          params: {
            token: { type: "string", hidden: true },
            label: { type: "string" },
          },
          changes: async () => ({ items: [] }),
          fetch: async () => null,
        });
      });`,
  });
  const bad = join(dir, "bad");
  files(bad, {
    "package.json": feed("@me/bad", "1.0.0", { owns: ["bad"] }),
    "src/index.ts": `
      import { defineCollector } from "@sowuu/sdk";
      export default defineCollector((ctx) => {
        ctx.source({
          id: "broken", title: "Broken", interval: 3600, relation: "own", writes: "bad",
          setup: "Line one\\nLine two",
          changes: async () => ({ items: [] }),
          fetch: async () => null,
        });
      });`,
  });

  const core = await startCore(dir, "laptop");
  await core.installExtension(await core.inspectExtension({ source: good }));
  const source = (await core.sources()).find((s) => s.extension === "me-good" && s.id === "watch");
  expect(source).toMatchObject({
    startsAgent: true,
    setup: "Check my notes at 19:00.",
    params: {
      token: { hidden: true },
      label: { type: "string" },
    },
  });
  const sub = await core.subscribe({ extension: "me-good", source: "watch" });
  expect(sub.startsAgent).toBe(true);
  expect(core.listSubscriptions().find((s) => s.id === sub.id)?.startsAgent).toBe(true);

  const failed = await core.installExtension(await core.inspectExtension({ source: bad }));
  expect(failed.state).toBe("failed");
  expect(failed.error).toMatch(/setup sentence.*one short line/);
});

test("commands wait while extensions start, never block pausing, and say honestly when the limit passes", async () => {
  const dir = tempDir();
  const gate = join(dir, "go");
  const entered = join(dir, "entered");
  const extDir = join(dir, "slow-ext");
  files(extDir, {
    "package.json": {
      name: "slow-ext",
      version: "1.0.0",
      sowuu: {
        title: "Slow",
        api: 1,
        collector: "./collector.ts",
        types: "./types.ts",
        owns: ["slow"],
      },
    },
    "types.ts": `
      import { defineTypes } from "@sowuu/sdk";
      export default defineTypes((ctx) => ctx.type({ id: "slow", title: "Slow" }));
    `,
    "collector.ts": `
      import { existsSync, writeFileSync } from "node:fs";
      import { defineCollector } from "@sowuu/sdk";
      writeFileSync(${JSON.stringify(entered)}, "");
      while (!existsSync(${JSON.stringify(gate)})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
      export default defineCollector((ctx) => {
        ctx.source({
          id: "items", title: "Items", interval: 3600, relation: "own", writes: "slow",
          changes: async () => ({ items: [{ id: "one", version: "1" }] }),
          fetch: async () => ({ title: "One", body: "Hello" }),
        });
        ctx.notifier({
          id: "bell", title: "Bell",
          readers: () => "nobody",
          send: async () => {},
        });
      });
    `,
  });

  // First boot with gate open: install the extension, add a subscription, and start a notifier confirmation.
  fs.writeFileSync(gate, "");
  const home = join(dir, "home");
  createConfig(home, { root: join(dir, "root"), name: "box" });
  const first = new Core(home, { builtinDir: join(dir, "none") });
  await first.start();
  await first.installExtension(await first.inspectExtension({ source: extDir }));
  const sub = await first.subscribe({ extension: "slow-ext", source: "items" });
  await first.tryNotifier({ extension: "slow-ext", source: "bell" });
  const trying = first.store.db.kv<{ tried: string; digest: string }>("tryingNotifier")!;
  // Find the 4-digit confirmation code by checking its digest.
  let code = "";
  for (let n = 1000; n < 10_000; n++) {
    if (createHash("sha256").update(`${trying.tried}:${n}`).digest("hex") === trying.digest) {
      code = String(n);
      break;
    }
  }
  expect(code).toMatch(/^\d{4}$/);
  await first.stop();

  // Restart with gate closed and a short limit so commands hit the starting timeout deterministically.
  fs.rmSync(gate);
  fs.rmSync(entered, { force: true });
  const second = new Core(home, { builtinDir: join(dir, "none"), startTimeout: 400 });
  const server = await serve(second, () => {});
  await second.start();
  const client = createClient(home);
  let secondClosed = false;
  const closeSecond = async () => {
    if (secondClosed) return;
    secondClosed = true;
    await new Promise((resolve) => server.close(resolve));
    if (second.store.db.sql.isOpen) await second.stop();
  };
  onTestFinished(async () => {
    fs.writeFileSync(gate, "");
    await closeSecond();
  });

  // Status, live lists, and pausing answer immediately without waiting for the stuck extension.
  expect((await client.status()).device.name).toBe("box");
  expect((await client.listExtensions()).find((e) => e.id === "slow-ext")?.state).toBe("starting");
  expect((await client.listSubscriptions()).map((s) => s.id)).toEqual([sub.id]);
  await expect(client.updateSubscription({ id: sub.id, enabled: false })).resolves.toBeTruthy();
  await expect(client.updateSubscription({ id: sub.id, enabled: true })).resolves.toBeNull();

  // While the extension stays stuck past the limit, commands fail with an honest sentence.
  await expect(client.notify({ target: "slow", on: false })).rejects.toThrow(
    /still starting after \d+ seconds\. Try again shortly\./,
  );
  await expect(client.runSubscription({ id: sub.id })).rejects.toThrow(
    /still starting after \d+ seconds\. Try again shortly\./,
  );
  await expect(client.confirmNotifier({ number: code })).rejects.toThrow(
    /still starting after \d+ seconds\. Try again shortly\./,
  );
  // The failed confirmation did not discard the pending code.
  expect((await client.notifications()).pending).toBe("slow-ext/bell");
  await closeSecond();

  // Restart with the normal start limit and gate closed so waiting commands never race a 400 ms timer.
  fs.rmSync(entered, { force: true });
  const third = new Core(home, { builtinDir: join(dir, "none") });
  const thirdServer = await serve(third, () => {});
  await third.start();
  const thirdClient = createClient(home);
  onTestFinished(async () => {
    fs.writeFileSync(gate, "");
    await new Promise((resolve) => thirdServer.close(resolve));
    if (third.store.db.sql.isOpen) await third.stop();
  });

  // Wait until the worker is actually blocked on the gate, then send commands that must wait for it.
  await eventually(() => expect(fs.existsSync(entered)).toBe(true));
  expect((await thirdClient.listExtensions()).find((e) => e.id === "slow-ext")?.state).toBe(
    "starting",
  );
  let settled = false;
  const waiting = Promise.all([
    thirdClient.notify({ target: "slow", on: false }),
    thirdClient.runSubscription({ id: sub.id }),
    thirdClient.confirmNotifier({ number: code }),
    thirdClient.checkExtension({ id: "slow-ext" }),
    thirdClient.listExtensions({ complete: true }),
    thirdClient.listSubscriptions({ complete: true }),
  ]).finally(() => {
    settled = true;
  });
  // Status still answers while the other commands remain queued behind the gate.
  expect((await thirdClient.status()).device.name).toBe("box");
  expect(settled).toBe(false);
  fs.writeFileSync(gate, "");
  const [muted, state, confirmed, report, exts, subs] = await waiting;
  expect(muted).toBe("slow");
  expect(state.stored).toBe(1);
  expect(confirmed.source).toBe("bell");
  expect(report.errors).toEqual([]);
  expect(exts.find((e) => e.id === "slow-ext")?.state).toBe("ready");
  expect(subs.some((s) => s.id === sub.id)).toBe(true);
});

test("esbuild stops after idle and restarts cleanly for the next build", async () => {
  const dir = tempDir();
  setCompilerIdle(50);
  onTestFinished(() => setCompilerIdle(15_000));
  files(join(dir, "ext-a"), {
    "package.json": feed("ext-a", "1.0.0", { owns: ["ext-a"] }),
    "src/index.ts": FEED_SOURCE,
  });
  files(join(dir, "ext-b"), {
    "package.json": feed("ext-b", "1.0.0", { owns: ["ext-b"] }),
    "src/index.ts": FEED_SOURCE,
  });
  const core = await startCore(dir, "laptop");
  const a = await core.inspectExtension({ source: join(dir, "ext-a") });
  await core.installExtension({ token: a.token });
  // Wait past the 50 ms idle timer so the background esbuild service exits.
  await new Promise((r) => setTimeout(r, 150));
  // Installing a second extension compiles cleanly by transparently restarting esbuild.
  const b = await core.inspectExtension({ source: join(dir, "ext-b") });
  await core.installExtension({ token: b.token });
  expect(core.listExtensions().filter((e) => ["ext-a", "ext-b"].includes(e.id))).toHaveLength(2);
});
