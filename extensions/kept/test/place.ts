/** Devices with a server between them, a web site, programs of services, and a clock that a test can move. */
import { execFile, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import * as fs from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import * as net from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeEach, vi } from "vite-plus/test";
import type { Resource, Values } from "@sowuu/sdk";
import { call, createClient, NotRunningError } from "../../../packages/core/src/ipc.ts";
import { removeDir } from "../../../packages/core/test/remove-dir.ts";

const CLI = join(import.meta.dirname, "../../../packages/cli/dist/main.mjs");
const run = promisify(execFile);
const onWindows = process.platform === "win32";
const DAY = 86_400_000;

/** Puts a program into a directory as npm does, and returns its path. `code` is CommonJS. */
export function putProgram(dir: string, name: string, code: string): string {
  const path = join(dir, name);
  if (!onWindows) {
    fs.writeFileSync(path, `#!/usr/bin/env node\n${code}`, { mode: 0o755 });
    return path;
  }
  fs.writeFileSync(`${path}.js`, code);
  fs.writeFileSync(`${path}.cmd`, `@ECHO off\r\nnode "%~dp0${name}.js" %*\r\n`);
  return `${path}.cmd`;
}

export const eventually = <T>(check: () => T | Promise<T>): Promise<T> =>
  vi.waitFor(check, { timeout: 30_000, interval: 150 });

export class Place {
  readonly dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "kept-")));
  readonly bin = join(this.dir, "bin");
  readonly #devices: Device[] = [];
  #server: ChildProcess | undefined;
  /** Between the devices and the server. */
  #way: net.Server | undefined;
  readonly #connections = new Set<net.Socket>();
  #isOff = false;
  #connect: string[] = [];
  /** When the present test begins, in hours from the real time. */
  #begin = 0;

  constructor() {
    fs.mkdirSync(this.bin);
    this.clock(0);
    if (onWindows) return;
    fs.mkdirSync(join(this.dir, "node"));
    fs.symlinkSync(process.execPath, join(this.dir, "node/node"));
  }

  /** What a device finds besides the programs of a test. A real `gh` can be anywhere else, as on the runners of GitHub. */
  get #system(): string[] {
    return onWindows
      ? [dirname(process.execPath), join(process.env.SystemRoot!, "System32")]
      : [join(this.dir, "node")];
  }

  /** Another test begins. So much later, no page of an earlier one is checked any more. */
  begin(): void {
    this.#begin += 400 * 24;
    this.clock(0);
  }

  async close(): Promise<void> {
    const serverExited =
      this.#server && this.#server.exitCode === null && this.#server.signalCode === null
        ? once(this.#server, "exit")
        : Promise.resolve();
    this.#server?.kill("SIGKILL");
    this.disconnect(true);
    this.#way?.close();
    await Promise.allSettled([serverExited, ...this.#devices.map((d) => d.stop())]);
    removeDir(this.dir);
  }

  /** What it prints and how it ends can change while a test runs. */
  program(name: string): { answer(text: unknown): void; fail(text: string, code?: number): void } {
    const said = join(this.dir, `${name}.json`);
    const code = `const fs = require("fs");
fs.appendFileSync(${JSON.stringify(`${said}.calls`)}, JSON.stringify(process.argv.slice(2)) + "\\n");
const { out = "", error = "", code = 0 } = JSON.parse(fs.readFileSync(${JSON.stringify(said)}, "utf8"));
process.stdout.write(out);
process.stderr.write(error);
process.exitCode = code;
`;
    putProgram(this.bin, name, code);
    const write = (value: object) => fs.writeFileSync(said, JSON.stringify(value));
    write({});
    return {
      answer: (out) => write({ out: typeof out === "string" ? out : JSON.stringify(out) }),
      fail: (error, code = 1) => write({ error, code }),
    };
  }

  calls(name: string): string[][] {
    const path = join(this.dir, `${name}.json.calls`);
    if (!fs.existsSync(path)) return [];
    const lines = fs.readFileSync(path, "utf8").trim().split("\n");
    return lines.map((line) => JSON.parse(line) as string[]);
  }

  /** The time on all devices, in hours from the beginning of the test. */
  clock(hours: number): void {
    fs.writeFileSync(join(this.dir, "clock"), String(this.#begin + hours));
  }

  /** When the test began, on the clock of the devices. */
  get start(): number {
    return Date.now() + this.#begin * 3600_000;
  }

  /** A day as on the devices, so many days from the beginning of the test. */
  day = (days: number): string => new Date(this.start + days * DAY).toLocaleDateString("sv");

  file(name: string, text: string): string {
    const path = join(this.dir, name);
    fs.writeFileSync(path, text);
    return path;
  }

  async serve(): Promise<void> {
    const args = [CLI, "server", "--data", join(this.dir, "server"), "--port", "0"];
    this.#server = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    for await (const chunk of this.#server.stdout!) {
      out += String(chunk);
      const [, port, token] = /127\.0\.0\.1:(\d+)[\s\S]*space: (\S+)\n/.exec(out) ?? [];
      if (!token) continue;
      this.#way = net.createServer((here) => {
        if (this.#isOff) return void here.destroy();
        const there = net.connect(Number(port), "127.0.0.1");
        for (const [socket, other] of [
          [here, there],
          [there, here],
        ] as const) {
          this.#connections.add(socket);
          socket
            .on("error", () => {})
            .on("close", () => {
              this.#connections.delete(socket);
              other.destroy();
            });
          socket.pipe(other);
        }
      });
      await new Promise<void>((done) => this.#way!.listen(0, "127.0.0.1", done));
      const { port: way } = this.#way.address() as AddressInfo;
      this.#connect = [`http://127.0.0.1:${way}`, "--token", token];
      return;
    }
    throw new Error(`The server did not start: ${out}`);
  }

  /** As if all devices were offline. */
  disconnect(isOff: boolean): void {
    this.#isOff = isOff;
    if (isOff) for (const socket of this.#connections) socket.destroy();
  }

  async device(name: string, hasPrograms = true): Promise<Device> {
    const device = new Device(this.dir, name, [
      ...(hasPrograms ? [this.bin] : []),
      ...this.#system,
    ]);
    const [first] = this.#devices;
    this.#devices.push(device);
    if (first) {
      const { invite } = await first.json<{ invite: string }>("invite");
      await device.cli("join", invite, "--root", device.root, "--name", name);
    } else {
      await device.cli("init", "--root", device.root, "--name", name);
      if (this.#server) await device.cli("connect", ...this.#connect);
    }
    return device;
  }
}

export class Device {
  readonly root: string;
  readonly home: string;
  /** What a command would ask the background process. Most of what a test wants to know needs no command. */
  readonly client: ReturnType<typeof createClient>;
  readonly #env: Record<string, string>;

  constructor(dir: string, name: string, path: string[]) {
    this.root = join(dir, name, "context");
    this.home = join(dir, name, "home");
    this.client = createClient(this.home);
    this.#env = {
      PATH: path.join(delimiter),
      HOME: this.home,
      USERPROFILE: this.home,
      // The socket can be there, and the test looks for it too.
      TMPDIR: tmpdir(),
      SOWUU_HOME: this.home,
      SOWUU_ACTOR: "tester",
      SHELL: "/usr/bin/false",
      NODE_OPTIONS: `--import=${pathToFileURL(join(import.meta.dirname, "clock.mjs")).href}`,
      TEST_CLOCK: join(dir, "clock"),
      CLAUDE_CONFIG_DIR: join(this.home, "claude"),
      CODEX_HOME: join(this.home, "codex"),
    };
  }

  async cli(...args: string[]): Promise<string> {
    const child = run(process.execPath, [CLI, ...args], { env: this.#env, encoding: "utf8" });
    child.child.stdin!.end();
    return (await child).stdout.trim();
  }

  async json<T>(...args: string[]): Promise<T> {
    return JSON.parse(await this.cli("--json", ...args)) as T;
  }

  async stop(): Promise<void> {
    await call(this.home, "shutdown");
    await vi.waitFor(() => expectGone(this.home), { timeout: 20_000, interval: 50 });
  }

  /** What a script of the skill says, also when it fails. */
  async script(name: string, ...args: string[]): Promise<string> {
    const path = join(this.root, `skills/kept/scripts/${name}.ts`);
    try {
      return await this.cli("run", path, ...args);
    } catch (error) {
      const { stdout = "", stderr = "" } = error as { stdout?: string; stderr?: string };
      return `FAILED ${stdout}${stderr}`.trim();
    }
  }

  keep = (url: string, ...args: string[]) => this.script("keep", "--url", url, ...args);
  at = (url: string, date: string) => this.script("at", "--url", url, "--date", date);

  /** What the background does when it is time. Says why if it could not do everything. */
  async check(): Promise<string> {
    const all = await this.client.listSubscriptions();
    const said = all
      .filter((s) => s.extension === "kept" && s.here)
      .map(({ id }) =>
        this.client.runSubscription({ id }).then(
          () => "",
          (error: Error) => error.message,
        ),
      );
    return (await Promise.all(said)).join("\n");
  }

  /** A button on the page of a copy. */
  async press(url: string, action: string): Promise<void> {
    const { uri, revision } = await this.copy(url);
    await this.client.act({ target: uri, action, actor: "desktop", seen: revision });
  }

  copies = () => this.client.list({ prefix: "personal/kept" });

  async copy(url: string): Promise<Resource & { text: string; paths: string[] }> {
    const found = (await this.copies()).find(({ meta }) => meta.url === url);
    if (!found) throw new Error(`There is no copy of ${url}`);
    const resource = (await this.client.read({ uri: found.uri }))!;
    const paths = fs.readdirSync(resource.dir, { recursive: true, encoding: "utf8" });
    return {
      ...resource,
      paths: paths.map((path) => path.replaceAll(sep, "/")),
      text: fs.readFileSync(join(resource.dir, "index.md"), "utf8"),
    };
  }

  /** The texts of a copy by time, the oldest first. */
  async versions(url: string): Promise<string[]> {
    const { dir, paths } = await this.copy(url);
    return paths
      .filter((p) => /^original\/v\/.*(?<!\.comments)\.md$/.test(p))
      .sort()
      .map((p) => fs.readFileSync(join(dir, p), "utf8"));
  }

  /** What the extension wrote down on this device. */
  database<T>(use: (db: DatabaseSync) => T): T {
    const db = new DatabaseSync(join(this.home, fs.globSync("**/kept.db", { cwd: this.home })[0]!));
    try {
      return use(db);
    } finally {
      db.close();
    }
  }
}

async function expectGone(home: string): Promise<void> {
  const error = await call(home, "status").catch((e: unknown) => e);
  if (!(error instanceof NotRunningError)) throw new Error("It is still running");
}

export const troubleOf = (copy: { meta: Values }) =>
  (copy.meta.details as Values).trouble as Values | undefined;

type Handler = (request: IncomingMessage, response: ServerResponse) => void;

export interface Site {
  url: string;
  pages: Record<string, string | Handler>;
}

/**
 * One place for all tests of a file, which run one after the other, because starting a device takes longer than most of
 * them. Each test begins 400 days after the one before, when no earlier page is checked any more. It has a web site of
 * its own, whose pages can change at any time.
 */
export async function onePlace(): Promise<{ place: Place; web: Site }> {
  // Programs start ten times slower on some computers of CI.
  vi.setConfig({ testTimeout: 120_000 });
  const place = new Place();
  const web: Site = { url: "", pages: {} };
  let count = 0;
  const server = createServer((request, response) => {
    const site = `/${count}`;
    const found = request.url!.startsWith(`${site}/`)
      ? web.pages[request.url!.slice(site.length)]
      : undefined;
    if (typeof found === "function") found(request, response);
    else if (found === undefined) response.writeHead(404).end();
    else response.writeHead(200, { "content-type": "text/html" }).end(found);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  beforeEach(() => {
    place.begin();
    web.url = `http://127.0.0.1:${port}/${++count}`;
    web.pages = {};
  });
  afterAll(async () => {
    server.close();
    server.closeAllConnections();
    await place.close();
  });
  return { place, web };
}

export const page = (title: string, text: string): string =>
  `<!doctype html><html><head><title>${title}</title></head><body><main><h1>${title}</h1><p>${text}</p></main></body></html>`;
