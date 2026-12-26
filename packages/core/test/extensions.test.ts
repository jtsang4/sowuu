import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { DiskStorage, listen, SyncServer } from "@sowuu/server";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { createConfig } from "../src/config.ts";
import { Core } from "../src/core.ts";
import type { CoreOptions } from "../src/core.ts";
import { tempDir } from "./helpers.ts";

const eventually = <T>(check: () => T | Promise<T>) =>
  vi.waitFor(check, { timeout: 30_000, interval: 50 });

async function startCore(dir: string, name: string, options: CoreOptions = {}): Promise<Core> {
  const home = join(dir, name);
  createConfig(home, { root: join(dir, `${name}-context`), name });
  const core = new Core(home, options);
  onTestFinished(() => core.stop());
  await core.start();
  await core.extensions.reconcile();
  return core;
}

function files(dir: string, content: Record<string, string | object>): void {
  for (const [name, text] of Object.entries(content)) {
    fs.mkdirSync(join(dir, name, ".."), { recursive: true });
    fs.writeFileSync(join(dir, name), typeof text === "string" ? text : JSON.stringify(text));
  }
}

const feed = (name: string, version: string, extra: object = {}) => ({
  name,
  version,
  sowuu: { title: "Feed", api: 1, backend: "./src/index.ts", owns: ["feed"], ...extra },
});

/** A source over a JSON file that maps item IDs to texts. */
const FEED_SOURCE = `
import { defineBackend } from "@sowuu/sdk";
import { readFile } from "node:fs/promises";
export default defineBackend((ctx) => {
  ctx.source({
    id: "items", title: "Items", interval: 3600, relation: "followed", writes: "feed",
    params: { file: { type: "string", required: true } },
    async changes({ params }) {
      const all = JSON.parse(await readFile(params.file as string, "utf8")) as Record<string, string>;
      if ("crash" in all) process.exit(1);
      return { items: Object.entries(all).map(([id, text]) => ({ id, version: text })) };
    },
    async fetch({ id, version }) {
      if (version === "broken") throw new Error("upstream is broken");
      return { title: id, body: version, files: { "original/raw.bin": new Uint8Array([1, 2, 3]) } };
    },
  });
});`;

function commitAll(repo: string, message: string): void {
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" });
  if (!fs.existsSync(join(repo, ".git"))) git("init", "-q", "-b", "main");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", message);
}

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
  expect(await core.installExtension(plan)).toMatchObject({ state: "running", error: null });

  const file = join(dir, "feed.json");
  fs.writeFileSync(file, JSON.stringify({ a: "one", b: "broken" }));
  expect(() => core.subscribe({ extension: "me-feed", source: "items" })).toThrow(
    '"file" is required',
  );
  const { id } = core.subscribe({ extension: "me-feed", source: "items", params: { file } });
  await expect(core.runSubscription({ id })).rejects.toThrow("b: upstream is broken");
  expect(core.read({ uri: "sowuu://personal/feed/a" })).toMatchObject({
    body: "one\n",
    kind: "synced",
    meta: { title: "a", relation: "followed" },
  });

  fs.writeFileSync(file, JSON.stringify({ a: "two", b: "fixed" }));
  expect(await core.runSubscription({ id })).toMatchObject({ error: null });
  expect(core.read({ uri: "sowuu://personal/feed/b" })?.body).toBe("fixed\n");
  expect(core.history({ uri: "sowuu://personal/feed/a" })).toHaveLength(2);

  // What the user deleted does not come back.
  core.remove({ uri: "sowuu://personal/feed/a" });
  fs.writeFileSync(file, JSON.stringify({ a: "three", b: "fixed" }));
  await core.runSubscription({ id });
  expect(core.read({ uri: "sowuu://personal/feed/a" })).toBeNull();

  fs.writeFileSync(file, JSON.stringify({ crash: "" }));
  await expect(core.runSubscription({ id })).rejects.toThrow("process stopped");
  expect(core.listExtensions().find((e) => e.id === "me-feed")).toMatchObject({ state: "failed" });
  await core.reloadExtension({ id: "me-feed" });
  expect(core.listExtensions().find((e) => e.id === "me-feed")).toMatchObject({ state: "running" });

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
  const server = createServer((request, response) => {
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

  const server = new SyncServer({
    dataDir: join(dir, "server"),
    storage: new DiskStorage(join(dir, "server/blobs")),
  });
  const running = await listen(server, { port: 0, hostname: "127.0.0.1" });
  onTestFinished(() => running.close());
  const url = `http://127.0.0.1:${running.port}`;

  const [laptop, devbox] = await Promise.all([
    startCore(dir, "laptop", npm("s3cret")),
    startCore(dir, "devbox", npm("s3cret")),
  ]);
  const plan = await laptop.inspectExtension({ source: "@corp/feed" });
  expect(plan).toMatchObject({ version: "1.0.0", added: ["network: v1.0.0.example.com"] });
  await laptop.installExtension(plan);
  expect(fs.existsSync(join(dir, "pwned"))).toBe(false);
  registry.publish("1.1.0", FEED_SOURCE);

  await laptop.connect({ server: url, token: server.accessToken });
  await devbox.join({ invite: await laptop.invite() });
  await eventually(() => {
    expect(devbox.listExtensions().find((e) => e.id === "corp-feed")).toMatchObject({
      state: "running",
      version: "1.0.0",
    });
  });

  // The subscription runs only where it was created. The other device receives the result.
  const file = join(dir, "feed.json");
  fs.writeFileSync(file, JSON.stringify({ a: "from upstream" }));
  laptop.subscribe({ extension: "corp-feed", source: "items", params: { file } });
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

test("a local extension with a processor derives content without triggering itself", async () => {
  const dir = tempDir();
  files(join(dir, "digest"), {
    "package.json": {
      name: "digest",
      version: "0.0.1",
      sowuu: { title: "Digest", api: 1, backend: "index.ts", owns: ["digest"] },
    },
    "index.ts": `
import { defineBackend } from "@sowuu/sdk";
export default defineBackend((ctx) => ctx.processor({
  id: "titles", title: "Titles", watches: ["note", "digest"],
  async run() {
    const notes = await ctx.resources.list("note");
    return [{ path: "digest/notes/latest", title: "Notes", body: notes.map((n) => n.title).sort().join(", ") }];
  },
}));`,
  });
  const core = await startCore(dir, "laptop");
  const plan = await core.inspectExtension({ source: `file:${join(dir, "digest")}` });
  await core.installExtension(plan);
  core.write({ uri: "sowuu://personal/note/one", files: { "index.md": "# One\n" } });
  core.write({ uri: "sowuu://personal/note/two", files: { "index.md": "# Two\n" } });
  await eventually(() => {
    expect(core.read({ uri: "sowuu://personal/digest/notes/latest" })?.body).toBe("One, Two\n");
  });
  expect(() =>
    core.write({ uri: "sowuu://personal/digest/notes/latest", files: { "index.md": "x" } }),
  ).toThrow("read-only");
  await new Promise((resolve) => setTimeout(resolve, 2500));
  expect(core.history({ uri: "sowuu://personal/digest/notes/latest" })).toHaveLength(1);
  await core.removeExtension({ id: "digest" });
  expect(core.read({ uri: "sowuu://personal/digest/notes/latest" })).not.toBeNull();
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
