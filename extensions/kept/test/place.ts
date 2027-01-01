/** Devices with a server between them, a web site, programs of services, and a clock that a test can move. */
import { execFile, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";
import { test as base, vi } from "vite-plus/test";
import type { Resource, ResourceSummary } from "@sowuu/sdk";
import { createClient } from "../../../packages/core/src/ipc.ts";

const CLI = join(import.meta.dirname, "../../../packages/cli/dist/main.mjs");
const run = promisify(execFile);

export const eventually = <T>(check: () => T | Promise<T>): Promise<T> =>
  vi.waitFor(check, { timeout: 30_000, interval: 150 });

export class Place {
  readonly dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "kept-")));
  readonly bin = join(this.dir, "bin");
  readonly #devices: Device[] = [];
  #server: ChildProcess | undefined;
  #connect: string[] = [];

  constructor() {
    fs.mkdirSync(this.bin);
    fs.mkdirSync(join(this.dir, "node"));
    fs.symlinkSync(process.execPath, join(this.dir, "node/node"));
  }

  async close(): Promise<void> {
    this.#server?.kill("SIGCONT");
    this.#server?.kill("SIGKILL");
    await Promise.allSettled(this.#devices.map((d) => d.cli("daemon", "stop")));
    fs.rmSync(this.dir, { recursive: true, force: true, maxRetries: 5 });
  }

  /** What it prints and how it ends can change while a test runs. */
  program(name: string): { answer(text: unknown): void; fail(text: string, code?: number): void } {
    const said = join(this.dir, `${name}.json`);
    const body = `#!/usr/bin/env node
const fs = require("fs");
fs.appendFileSync(${JSON.stringify(`${said}.calls`)}, JSON.stringify(process.argv.slice(2)) + "\\n");
const { out = "", error = "", code = 0 } = JSON.parse(fs.readFileSync(${JSON.stringify(said)}, "utf8"));
process.stdout.write(out);
process.stderr.write(error);
process.exitCode = code;
`;
    fs.writeFileSync(join(this.bin, name), body, { mode: 0o755 });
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

  /** The time on all devices, in hours from now. */
  clock(hours: number): void {
    fs.writeFileSync(join(this.dir, "clock"), String(hours));
  }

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
      this.#connect = [`http://127.0.0.1:${port}`, "--token", token];
      return;
    }
    throw new Error(`The server did not start: ${out}`);
  }

  /** As if all devices were offline. */
  disconnect(isOff: boolean): void {
    this.#server!.kill(isOff ? "SIGSTOP" : "SIGCONT");
  }

  async device(name: string, hasPrograms = true): Promise<Device> {
    const device = new Device(this.dir, name, hasPrograms ? [this.bin] : []);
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
  readonly #env: Record<string, string>;

  constructor(dir: string, name: string, bins: string[]) {
    this.root = join(dir, name, "context");
    this.home = join(dir, name, "home");
    this.#env = {
      PATH: [...bins, join(dir, "node"), "/usr/bin", "/bin"].join(delimiter),
      HOME: this.home,
      SOWUU_HOME: this.home,
      SOWUU_ACTOR: "tester",
      SHELL: "/usr/bin/false",
      NODE_OPTIONS: `--import=${join(import.meta.dirname, "clock.mjs")}`,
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
    const all = await this.json<{ id: string; extension: string; here: boolean }[]>("sub", "ls");
    const said = all
      .filter((s) => s.extension === "kept" && s.here)
      .map(({ id }) => this.cli("sub", "run", id).catch((e: { stdout: string }) => e.stdout));
    return (await Promise.all(said)).join("\n");
  }

  /** A button on the page of a copy. */
  async press(end: string, action: string): Promise<void> {
    const { uri, revision } = await this.copy(end);
    await createClient(this.home).act({ target: uri, action, actor: "desktop", seen: revision });
  }

  copies = () => this.json<ResourceSummary[]>("ls", "kept");

  /** The copy of an address that ends like this. */
  async copy(end: string): Promise<Resource & { text: string; paths: string[] }> {
    const found = (await this.copies()).find(
      ({ meta: { url } }) => typeof url === "string" && url.endsWith(end),
    );
    if (!found) throw new Error(`There is no copy of ${end}`);
    const resource = await this.json<Resource>("read", found.dir);
    const paths = fs.readdirSync(found.dir, { recursive: true, encoding: "utf8" });
    return {
      ...found,
      ...resource,
      paths,
      text: fs.readFileSync(join(found.dir, "index.md"), "utf8"),
    };
  }

  /** The texts of a copy by time, the oldest first. */
  async versions(end: string): Promise<string[]> {
    const { dir, paths } = await this.copy(end);
    return paths
      .filter((p) => /^original\/v\/.*(?<!\.comments)\.md$/.test(p))
      .sort()
      .map((p) => fs.readFileSync(join(dir, p), "utf8"));
  }
}

type Handler = (request: IncomingMessage, response: ServerResponse) => void;

export interface Site {
  url: string;
  pages: Record<string, string | Handler>;
}

export const test = base.extend<{ place: Place; web: Site }>({
  // eslint-disable-next-line no-empty-pattern
  place: async ({}, use) => {
    const place = new Place();
    place.clock(0);
    await use(place);
    await place.close();
  },
  /** A web site whose pages can change at any time. */
  // eslint-disable-next-line no-empty-pattern
  web: async ({}, use) => {
    const pages: Site["pages"] = {};
    const server = createServer((request, response) => {
      const found = pages[request.url!];
      if (typeof found === "function") found(request, response);
      else if (found === undefined) response.writeHead(404).end();
      else response.writeHead(200, { "content-type": "text/html" }).end(found);
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    await use({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, pages });
    server.close();
    server.closeAllConnections();
  },
});

export const page = (title: string, text: string): string =>
  `<!doctype html><html><head><title>${title}</title></head><body><main><h1>${title}</h1><p>${text}</p></main></body></html>`;

/** A day as on the devices, so many days from now. */
export const day = (days: number): string =>
  new Date(Date.now() + days * 86_400_000).toLocaleDateString("sv");
