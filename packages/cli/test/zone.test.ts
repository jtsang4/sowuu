import { execFile, spawn } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { createClient } from "@sowuu/core/ipc";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { stopDaemon } from "../src/launch.ts";
import { removeDir } from "../../core/test/remove-dir.ts";

const CLI = join(import.meta.dirname, "../dist/main.mjs");
const run = promisify(execFile);

/** Real processes, because the zone belongs to the whole process. */
function world() {
  const dir = fs.mkdtempSync(join(tmpdir(), "sowuu-zone-"));
  const stops: (() => unknown)[] = [];
  onTestFinished(async () => {
    for (const stop of stops.reverse()) await stop();
    removeDir(dir);
  });
  const device = (name: string, zone: string) => {
    const home = join(dir, name, "home");
    const env = {
      ...process.env,
      HOME: join(dir, name),
      SOWUU_HOME: home,
      CLAUDE_CONFIG_DIR: join(dir, name, "claude"),
      CODEX_HOME: join(dir, name, "codex"),
      TZ: zone,
    };
    stops.push(() => stopDaemon(home));
    const sowuu = async (...args: string[]) =>
      (await run(process.execPath, [CLI, ...args], { env })).stdout;
    return { home, root: join(dir, name, "context"), sowuu, client: createClient(home) };
  };
  const server = async () => {
    const args = [CLI, "server", "--data", join(dir, "server"), "--port", "0"];
    const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "inherit"] });
    stops.push(() => child.kill());
    let output = "";
    for await (const chunk of child.stdout) {
      output += String(chunk);
      const match = /127\.0\.0\.1:(\d+)[\s\S]*space: (\S+)\n/.exec(output);
      if (match) return { url: `http://127.0.0.1:${match[1]}`, token: match[2] as string };
    }
    throw new Error(`The server did not start: ${output}`);
  };
  return { dir, device, server };
}

/** What a time without a zone means in the process of an extension. */
const TYPES = `import { defineTypes } from "@sowuu/sdk";
export default defineTypes((ctx) => {
  ctx.type({
    id: "trip",
    title: "Trip",
    date: { field: "start" },
    create: { run: () => ({ title: "Trip", body: "" }) },
    actions: {
      when: {
        title: "When",
        input: { time: { type: "string", required: true } },
        run: ({ input }) => ({ message: new Date(input.time as string).toISOString() }),
      },
    },
  });
});`;

function trips(dir: string, collector?: string) {
  const extension = join(dir, "trips");
  fs.mkdirSync(extension);
  const manifest = {
    title: "Trips",
    api: 1,
    owns: ["trip"],
    types: "types.ts",
    collector: collector && "collector.ts",
  };
  const about = { name: "trips", version: "1.0.0", type: "module", sowuu: manifest };
  fs.writeFileSync(join(extension, "package.json"), JSON.stringify(about));
  fs.writeFileSync(join(extension, "types.ts"), TYPES);
  if (collector) fs.writeFileSync(join(extension, "collector.ts"), collector);
  return extension;
}

test("a server whose own zone has no name can still follow the app", async () => {
  const shelf = world().device("shelf", "UTC0");
  await shelf.sowuu("init", "--root", shelf.root, "--name", "shelf");
  const note = join(shelf.root, "personal/note/call");
  fs.mkdirSync(note, { recursive: true });
  fs.writeFileSync(join(note, "index.md"), "---\ntitle: Call\ndate: 2027-03-05T20:00Z\n---\n");
  await shelf.sowuu("scan");
  await shelf.client.here({ zone: "Asia/Kolkata" });
  expect(await shelf.sowuu("ls", "note", "--since", "2027-03-06")).toContain("Call");
});

test("the zone can change while an extension is starting", async () => {
  const { dir, device } = world();
  const shelf = device("shelf", "UTC");
  await shelf.sowuu("init", "--root", shelf.root, "--name", "shelf");
  const starting = join(dir, "starting");
  const extension = trips(
    dir,
    `import { defineCollector } from "@sowuu/sdk";
import { existsSync, writeFileSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
export default defineCollector(async () => {
  const file = ${JSON.stringify(starting)};
  writeFileSync(file, "");
  while (existsSync(file)) await setTimeout(20);
});`,
  );
  const loading = shelf.sowuu("ext", "add", extension, "--yes");
  await vi.waitFor(() => expect(fs.existsSync(starting)).toBe(true), 10_000);
  await shelf.client.here({ zone: "Asia/Shanghai" });
  fs.unlinkSync(starting);
  await loading;
  const { uri } = await shelf.client.act({ target: "trip", action: "create", input: {} });
  const input = { time: "2027-03-05T17:00" };
  const result = await shelf.client.act({ target: uri, action: "when", input });
  expect(result.message).toBe("2027-03-05T09:00:00.000Z");
});

test("a server on another clock reads and writes dates where the person is", async () => {
  const { dir, device, server } = world();
  const { url, token } = await server();
  const laptop = device("laptop", "Europe/London");
  const shelf = device("shelf", "UTC");
  await laptop.sowuu("init", "--root", laptop.root, "--name", "laptop");
  await laptop.sowuu("connect", url, "--token", token);
  const { invite } = JSON.parse(await laptop.sowuu("--json", "invite")) as { invite: string };
  await shelf.sowuu("join", invite, "--root", shelf.root, "--name", "shelf");

  await shelf.sowuu("ext", "add", trips(dir), "--yes");
  const resource = (path: string, text: string) => {
    fs.mkdirSync(join(shelf.root, path), { recursive: true });
    fs.writeFileSync(join(shelf.root, path, "index.md"), text);
  };
  resource("personal/trip/one", "---\ntitle: Trip\nstart: 2027-02-10T20:00Z\n---\n");
  resource("personal/note/late", "---\ntitle: Late call\ndate: 2027-02-10T20:00:00Z\n---\n");
  await shelf.sowuu("scan");
  const when = async (time: string) => {
    const target = "sowuu://personal/trip/one";
    return (await shelf.client.act({ target, action: "when", input: { time } })).message;
  };
  const soon = (check: () => Promise<void> | void) =>
    vi.waitFor(check, { timeout: 20_000, interval: 100 });
  const means = (time: string, instant: string) =>
    soon(async () => expect(await when(time)).toBe(instant));
  const list = () => fs.readFileSync(join(shelf.root, "personal/note/LIST.md"), "utf8");
  const zones = async () => [
    (await laptop.client.status()).zone,
    (await shelf.client.status()).zone,
  ];

  // Nobody has used the app anywhere, so each device has only its own clock.
  expect(await zones()).toEqual([null, null]);
  expect(await when("2027-02-10T18:00")).toBe("2027-02-10T18:00:00.000Z");
  expect(list()).toContain("2027-02-10");

  const arrives = (zone: string) => soon(async () => expect(await zones()).toEqual([zone, zone]));
  await laptop.client.here({ zone: "Asia/Shanghai" });
  await arrives("Asia/Shanghai");
  // The process of the extension was running before. A time that names its zone stays what it is.
  await means("2027-02-10T18:00", "2027-02-10T10:00:00.000Z");
  await means("2027-02-10T18:00+01:00", "2027-02-10T17:00:00.000Z");
  // 20:00 in UTC is the next day in Shanghai.
  await soon(() => expect(list()).toContain("2027-02-11"));
  expect(await shelf.sowuu("ls", "note", "--since", "2027-02-11")).toContain("Late call");
  // The command has a clock of its own.
  expect(await shelf.sowuu("ls", "trip")).toContain("start: 2027-02-11 04:00");
  // `read` and `history` print the same local YYYY-MM-DD HH:MM form, never raw UTC or locale AM/PM.
  expect(await laptop.sowuu("read", "trip/one")).toContain("start: 2027-02-11 04:00");
  expect(await shelf.sowuu("read", "trip/one")).toContain("start: 2027-02-11 04:00");
  const history = await shelf.sowuu("history", "trip/one");
  expect(history).toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
  expect(history).not.toMatch(/[AP]M/);

  // What the person does elsewhere later counts, also with the summer time there.
  await shelf.client.here({ zone: "Europe/Berlin" });
  await arrives("Europe/Berlin");
  expect(await shelf.sowuu("read", "trip/one")).toContain("start: 2027-02-10 21:00");
  await means("2027-02-10T18:00", "2027-02-10T17:00:00.000Z");
  await means("2027-07-10T18:00", "2027-07-10T16:00:00.000Z");
  await laptop.client.here({ zone: "Asia/Shanghai" });
  await arrives("Asia/Shanghai");

  // Using the app again, or a name that nobody knows, changes nothing that others could see.
  await shelf.client.here({ zone: "Asia/Shanghai" });
  await shelf.client.here({ zone: "Nowhere/City" });
  expect(await zones()).toEqual(["Asia/Shanghai", "Asia/Shanghai"]);

  await shelf.sowuu("daemon", "restart");
  await means("2027-02-10T18:00", "2027-02-10T10:00:00.000Z");
  // This device was last used in Shanghai too, even though it did not have to tell the others.
  await shelf.sowuu("disconnect");
  expect((await shelf.client.status()).zone).toBe("Asia/Shanghai");
  await means("2027-02-10T18:00", "2027-02-10T10:00:00.000Z");
});
