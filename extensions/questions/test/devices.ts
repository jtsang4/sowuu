import { execFile, execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { vi } from "vite-plus/test";
import { removeDir } from "../../../packages/core/test/remove-dir.ts";

// Real processes, as somebody has them after installing the package.
const CLI = join(import.meta.dirname, "../../../packages/cli/dist/main.mjs");
const run = promisify(execFile);

export const eventually = <T>(check: () => T | Promise<T>, timeout = 30_000) =>
  vi.waitFor(check, { timeout, interval: 100 });

export interface Shown {
  uri: string;
  dir: string;
  title: string;
  revision: string;
  body: string;
  meta: Record<string, unknown>;
  files: { path: string }[];
}

/** A directory with everything that the devices of one test have. */
export class Place {
  readonly dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "questions-")));
  /** What all devices find in `PATH`. */
  readonly bin = join(this.dir, "bin");
  /** Shared clock offset shim so deadline tests advance time instead of racing the wall clock. */
  readonly clockShim = join(this.dir, "clock.mjs");
  readonly #clock = join(this.dir, "clock");
  #shift = 0;
  readonly devices: Device[] = [];
  #server: ChildProcess | undefined;
  #port = 0;
  #token = "";

  constructor() {
    fs.mkdirSync(this.bin);
    fs.writeFileSync(this.#clock, "0");
    fs.writeFileSync(
      this.clockShim,
      `import { readFileSync } from "node:fs";
const RealDate = Date;
const shift = () => { try { return Number(readFileSync(${JSON.stringify(this.#clock)}, "utf8")) || 0; } catch { return 0; } };
globalThis.Date = new Proxy(RealDate, {
  apply: () => new RealDate(RealDate.now() + shift()).toString(),
  construct: (target, args) => new target(...(args.length === 0 ? [RealDate.now() + shift()] : args)),
  get: (target, prop, receiver) => prop === "now" ? () => RealDate.now() + shift() : Reflect.get(target, prop, receiver),
});`,
    );
  }

  now(): number {
    return Date.now() + this.#shift;
  }

  advance(ms: number): void {
    this.#shift += ms;
    fs.writeFileSync(this.#clock, String(this.#shift));
  }

  /** Limited runs on Windows require an executable. Forward the command line and pipes to Node.js. */
  program(name: string, file: string): void {
    const target = join(this.bin, name);
    if (process.platform !== "win32") {
      fs.writeFileSync(target, `#!/bin/sh\nexec "${process.execPath}" "${file}" "$@"\n`, {
        mode: 0o755,
      });
      return;
    }
    const launcher = `
Add-Type -OutputAssembly ${name}.exe -OutputType ConsoleApplication -TypeDefinition @'
using System;
using System.Diagnostics;
class Agent {
  public static int Main() {
    var line = Environment.CommandLine;
    var end = line[0] == '"' ? line.IndexOf('"', 1) + 1 : line.IndexOf(' ');
    var start = new ProcessStartInfo(${JSON.stringify(process.execPath)}, ${JSON.stringify('"' + file + '"')} + line.Substring(end));
    start.UseShellExecute = false;
    var child = Process.Start(start);
    child.WaitForExit();
    return child.ExitCode;
  }
}
'@`;
    execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", launcher], {
      cwd: this.bin,
    });
  }

  /** The first one stands alone until `serve` was called, and the others join it. */
  async device(name: string): Promise<Device> {
    const device = new Device(this, name);
    const [first] = this.devices;
    if (first) {
      const { invite } = await first.json<{ invite: string }>("invite");
      await device.type(`${invite}\n`, "join", "--root", device.root, "--name", name);
    } else {
      await device.cli("init", "--root", device.root, "--name", name);
      if (this.#server) {
        await device.cli("connect", `http://127.0.0.1:${this.#port}`, "--token", this.#token);
      }
    }
    this.devices.push(device);
    return device;
  }

  async serve(): Promise<void> {
    const args = [CLI, "server", "--data", join(this.dir, "server"), "--port", String(this.#port)];
    this.#server = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "inherit"] });
    let output = "";
    for await (const chunk of this.#server.stdout!) {
      output += String(chunk);
      const match = /127\.0\.0\.1:(\d+)[\s\S]*space: (\S+)\n/.exec(output);
      if (!match) continue;
      [this.#port, this.#token] = [Number(match[1]), match[2] as string];
      return;
    }
    throw new Error(`The server did not start: ${output}`);
  }

  /** Nobody reaches the server until `serve` is called again. */
  disconnect(): void {
    this.#server?.kill("SIGKILL");
  }

  async remove(): Promise<void> {
    const serverExited =
      this.#server && this.#server.exitCode === null && this.#server.signalCode === null
        ? once(this.#server, "exit")
        : Promise.resolve();
    this.disconnect();
    await Promise.allSettled([
      serverExited,
      ...this.devices.map((device) => device.cli("daemon", "stop")),
    ]);
    removeDir(this.dir);
  }
}

export class Device {
  readonly home: string;
  readonly root: string;
  readonly #place: Place;
  /** Who acts there. */
  actor = "tester";
  /** Runs in a command, before it reads the arguments, to simulate failure or a concurrent edit. */
  beforeCommand = "";

  constructor(place: Place, name: string) {
    this.#place = place;
    this.home = join(place.dir, name, "home");
    this.root = join(place.dir, name, "context");
  }
  get env() {
    const imports = [`--import=${pathToFileURL(this.#place.clockShim).href}`];
    if (this.beforeCommand) {
      imports.push(`--import=data:text/javascript,${encodeURIComponent(this.beforeCommand)}`);
    }
    return {
      ...process.env,
      PATH: [this.#place.bin, dirname(process.execPath), process.env.PATH].join(delimiter),
      SOWUU_HOME: this.home,
      NODE_OPTIONS: imports.join(" "),
      SOWUU_ACTOR: this.actor,
      // Never the profile, the programs, the logins, or the sessions of whoever runs the tests.
      SHELL: "/usr/bin/false",
      HOME: this.home,
      USERPROFILE: this.home,
      CLAUDE_CONFIG_DIR: join(this.home, "claude"),
      CODEX_HOME: join(this.home, "codex"),
      QUESTIONS_TEST: this.#place.dir,
    };
  }
  cli(...args: string[]): Promise<string> {
    return this.type("", ...args);
  }
  async type(input: string, ...args: string[]): Promise<string> {
    const running = run(process.execPath, [CLI, ...args], { env: this.env });
    running.child.stdin!.on("error", () => {}).end(input);
    return (await running).stdout.trim();
  }
  async json<T>(...args: string[]): Promise<T> {
    return JSON.parse(await this.cli("--json", ...args)) as T;
  }
  /** Runs a script of this skill, such as `ask`. */
  script(name: string, ...args: string[]): Promise<string> {
    return this.cli("run", join(this.root, `skills/questions/scripts/${name}.ts`), ...args);
  }
  /** Asks, and says where the question is, below the context directory. */
  async ask(draft: Record<string, unknown>): Promise<string> {
    const file = join(this.root, "skills/questions/scripts/ask.ts");
    const said = await this.type(JSON.stringify(draft), "run", file, "--stdin");
    return said.split("\n")[0]!.slice(this.root.length + 1);
  }
  /** The path on this device, as Sowuu prints it for every shell. */
  at = (path: string): string => join(this.root, path).replaceAll(sep, "/");
  question = (path: string): Promise<Shown> => this.json<Shown>("read", this.at(path));
  write(file: string, content: string): void {
    fs.mkdirSync(dirname(this.at(file)), { recursive: true });
    fs.writeFileSync(this.at(file), content);
  }
  read(file: string): string | null {
    return fs.existsSync(this.at(file)) ? fs.readFileSync(this.at(file), "utf8") : null;
  }
}
