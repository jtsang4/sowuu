import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vite-plus/test";
import type { Result } from "../src/convert.ts";
import { entriesOf } from "../src/details.ts";
import { findProgram, isSafeId, programCall, readInput, readOne, select } from "../src/input.ts";
import { open } from "../src/state.ts";

const secrets = { get: async () => "fake-key" };
function temporary() {
  const dir = mkdtempSync(join(tmpdir(), "source-"));
  onTestFinished(() => rmSync(dir, { force: true, recursive: true }));
  return dir;
}

test("a credential goes only to the selected address and cannot reappear in a sample", async () => {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    seen.push(req.url!);
    if (req.url === "/away") res.writeHead(302, { Location: "/other" }).end();
    else if (req.url === "/echo") res.end(req.headers["x-key"]);
    else
      res
        .setHeader("X-Private", "never")
        .end(req.headers["x-key"] === "fake-key" ? "hello" : "denied");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  onTestFinished(() => {
    server.close();
  });
  const get = (route: string) =>
    readInput(
      select({
        url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/${route}`,
        header: "X-Key",
      }),
      "club",
      secrets,
      tmpdir(),
    );
  expect(await get("ok")).toBe("hello");
  await expect(get("away")).rejects.toThrow(/Ask.*\/other/);
  await expect(get("echo")).rejects.toThrow(/key/);
  expect(seen).toEqual(["/ok", "/away", "/echo"]);
});

test("only adding a trailing slash to a public address needs no new decision", async () => {
  let location = "/oar/";
  const server = createServer((_, res) => res.writeHead(301, { Location: location }).end());
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  onTestFinished(() => {
    server.close();
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/oar`;
  const get = (header?: string) => readInput(select({ url, header }), "club", secrets, tmpdir());
  await expect(get()).rejects.toThrow(`Try ${url}/`);
  await expect(get("X-Key")).rejects.toThrow(/Ask/);
  for (location of ["/0ar", "/oar/?all", "https://club.example/oar/"]) {
    await expect(get()).rejects.toThrow(/Ask/);
  }
});

test("only a bounded file or the direct output of the chosen program is read", async () => {
  const file = join(temporary(), "export.csv");
  writeFileSync(file, "x".repeat(256 * 1024 + 1));
  await expect(readInput(select({ file }), "tank", secrets, tmpdir())).rejects.toThrow(/256/);
  const arg = "a & echo b";
  const command = JSON.stringify([
    process.execPath,
    "-e",
    "process.stdout.write(process.argv[1])",
    arg,
  ]);
  expect(await readInput(select({ command }), "desk", secrets, temporary())).toBe(arg);
});

test("Windows resolves .cmd programs from npm and passes arguments without shell parsing", () => {
  const dir = temporary();
  // npm writes both an extensionless Unix shim and a .cmd wrapper beside it.
  writeFileSync(join(dir, "calendar"), "#!/bin/sh\necho unix\n");
  chmodSync(join(dir, "calendar"), 0o755);
  writeFileSync(join(dir, "calendar.cmd"), "@echo off\r\n");
  chmodSync(join(dir, "calendar.cmd"), 0o755);
  mkdirSync(join(dir, "folder.cmd"));
  expect(findProgram("calendar", dir, true)).toBe(join(realpathSync(dir), "calendar.cmd"));
  expect(findProgram("folder", dir, true)).toBeNull();

  const call = programCall("C:\\npm files\\calendar.cmd", ["a&calc", "%PATH%", "b\\"], true);
  expect(call.verbatim).toBe(true);
  expect(call.args).toEqual([
    "/d",
    "/v:off",
    "/s",
    "/c",
    '""%SOWUU_PART_0%" "%SOWUU_PART_1%" "%SOWUU_PART_2%" "%SOWUU_PART_3%""',
  ]);
  expect(call.env["SOWUU_PART_0"]).toBe("C:\\npm files\\calendar.cmd");
  expect(call.env["SOWUU_PART_1"]).toBe("a&calc");
  expect(call.env["SOWUU_PART_2"]).toBe("%PATH%");
  expect(call.env["SOWUU_PART_3"]).toBe("b\\\\");
  expect(() => programCall("calendar.cmd", ['say "hi"'], true)).toThrow(".cmd");
});

test("a concurrent preview cannot overwrite another source's approved input", () => {
  const dir = temporary();
  const old = open(dir, "club");
  const source = {
    name: "club",
    context: "c",
    input: { kind: "file" as const, path: "a" },
    sample: "a",
    empty: false,
  };
  open(dir, "club").save(source);
  expect(() => old.save({ ...source, sample: "b" })).toThrow(/changed/);
  expect(open(dir, "club").source).toEqual(source);
  expect(() => open(dir, "../other")).toThrow();
});

// Windows needs special rights for links, and its scripts are no programs.
test.skipIf(process.platform === "win32")(
  "synced content never decides what runs, and an update of a program does not end the approval",
  async () => {
    const dir = temporary();
    const context = join(dir, "sowuu");
    mkdirSync(context);
    const program = (path: string, says: string) => {
      writeFileSync(path, `#!/bin/sh\necho ${says}\n`);
      chmodSync(path, 0o755);
      return path;
    };
    const synced = program(join(context, "read.sh"), "synced");
    const link = join(dir, "calendar");
    const ask = (...command: string[]) =>
      readInput(select({ command: JSON.stringify(command) }), "desk", secrets, context);
    for (const command of [[synced], ["/bin/sh", synced], ["/bin/sh", "-c", `. ${synced}`]])
      await expect(ask(...command)).rejects.toThrow(/outside the context directory/);

    symlinkSync(program(join(dir, "calendar-1"), "one"), link);
    const approved = select({ command: JSON.stringify([link]) });
    const read = () => readInput(approved, "desk", secrets, context);
    expect(await read()).toBe("one\n");
    rmSync(join(dir, "calendar-1"));
    rmSync(link);
    symlinkSync(program(join(dir, "calendar-2"), "two"), link);
    expect(await read()).toBe("two\n");
    rmSync(link);
    symlinkSync(synced, link);
    await expect(read()).rejects.toThrow(/outside the context directory/);
  },
);

test("a program gives several lists and single entries, and an ID is never more than an argument", async () => {
  const dir = temporary();
  const show = [process.execPath, "-p", "process.argv.slice(1).join('|')"];
  const input = select({
    command: JSON.stringify([
      [...show, "a"],
      [...show, "b"],
    ]),
    detail: JSON.stringify([...show, "show", "x{id}"]),
  });
  expect(await readInput(input, "x", secrets, dir)).toEqual(["a\n", "b\n"]);
  if (input.kind !== "program") throw new Error("Expected a program");
  for (const id of ["m_12-a", "a@b.example", "AAMkAGI2=", "9".repeat(200)]) {
    expect(isSafeId(id)).toBe(true);
    expect(await readOne(input, id, dir)).toBe(`show|x${id}\n`);
  }
  for (const id of [
    "",
    "-rf",
    "--flag",
    ".",
    "..",
    "../x",
    "a/b",
    "a\\b",
    "a b",
    "a\n",
    "'a'",
    'a"',
    "@file",
    "$(x)",
    "%PATH%",
    "a;b",
    "a\0",
    "9".repeat(300),
  ])
    expect(isSafeId(id), id).toBe(false);
  const command = JSON.stringify([process.execPath, "a"]);
  for (const detail of [[process.execPath, "show"], ["other", "{id}"], "x"])
    expect(() => select({ command, detail: JSON.stringify(detail) })).toThrow();
  expect(() => select({ file: join(dir, "x"), detail: command })).toThrow(/--command/);
});

test.skipIf(process.platform === "win32")(
  "whole entries are read once, one at a time, and a service that wants a pause gets one",
  async () => {
    const dir = temporary();
    const context = join(dir, "files");
    mkdirSync(context);
    const program = join(dir, "mail");
    const log = join(dir, "log");
    const down = join(dir, "down");
    writeFileSync(
      program,
      `#!/bin/sh\necho "$2" >> "${log}"\n[ -e "${down}" ] && exit 1\n[ "$2" = broken ] && exit 1\necho "all of $2"\n`,
    );
    chmodSync(program, 0o755);
    const input = select({
      command: JSON.stringify([program, "list"]),
      detail: JSON.stringify([program, "show", "{id}"]),
    });
    const code = `function items(text) { return JSON.parse(text).map(([id, said, detail]) =>
      ({ id, title: id, body: said, detail })) }
    function detail(text, row) { return { body: row.body + ": " + text.trim() } }`;
    const calls = () => {
      const all = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
      rmSync(log, { force: true });
      return all;
    };
    const list = (...rows: [id: string, said: string, detail?: string | null][]) =>
      JSON.stringify(rows);
    const cache = {};
    let good: Result | undefined;
    const check = async (text: string) => {
      const live = good && { good, forms: good.forms };
      good = await entriesOf({ input, context, empty: false }, code, text, cache, live);
      return good.rows.map((row) => (row.unread ? "only " : "") + row.body);
    };
    // Two entries can share a text, and one needs none.
    const some = list(["a", "x", "m1"], ["b", "y", "m1"], ["c", "z", null], ["d", "w", "--all"]);
    expect(await check(some)).toEqual(["x: all of m1", "y: all of m1", "z", "only w"]);
    expect(calls()).toEqual(["m1"]);
    await check(some);
    expect(calls()).toEqual([]);

    writeFileSync(down, "");
    const ids = Array.from({ length: 9 }, (_, i) => `n${i}`);
    const many = list(...ids.map((id): [string, string, string] => [id, "s", id]), [
      "a",
      "new",
      "m1",
    ]);
    // What the list says now does not fit the text of before.
    expect((await check(many)).every((body) => body.startsWith("only "))).toBe(true);
    expect(calls()).toEqual(["n0", "n1", "n2"]);
    rmSync(down);
    expect((await check(many)).filter((body) => body.startsWith("only "))).toEqual([]);
    // Those that failed come after the others.
    expect(calls()).toEqual([...ids.slice(3), "m1", ...ids.slice(0, 3)]);
  },
);

test.skipIf(process.platform === "win32")(
  "a conversion that fails does not ask the service again",
  async () => {
    const dir = temporary();
    const context = join(dir, "files");
    mkdirSync(context);
    const program = join(dir, "mail");
    writeFileSync(program, `#!/bin/sh\necho "$2" >> "${join(dir, "log")}"\necho text\n`);
    chmodSync(program, 0o755);
    const input = select({
      command: JSON.stringify([program, "list"]),
      detail: JSON.stringify([program, "show", "{id}"]),
    });
    const items = `function items() { return [{ id: "a", title: "A", body: "b", detail: "m1" }] }`;
    const cache = {};
    const preview = (code: string) => entriesOf({ input, context, empty: false }, code, "x", cache);
    // Every object has something with this name.
    const named =
      items.replace("m1", "constructor") + "function detail(text) { return { body: text } }";
    expect((await preview(named)).rows[0]?.body).toBe("text\n");
    rmSync(join(dir, "log"));
    for (const detail of ["", "JSON.parse(text)", "return text", "return {body: Math.random()+''}"])
      await expect(preview(`${items} function detail(text) { ${detail} }`)).rejects.toThrow(/"m1"/);
    await expect(preview(items)).rejects.toThrow(/detail/);
    // Another title in the preview is no change at the service.
    const fixed = items.replace('"A"', '"B"') + "function detail(text) { return { body: text } }";
    expect((await preview(fixed)).rows[0]?.body).toBe("text\n");
    expect(readFileSync(join(dir, "log"), "utf8")).toBe("m1\n");
  },
);

test.skipIf(process.platform === "win32")(
  "whole texts have a limit together, and entries with them may not move to other ids",
  async () => {
    const dir = temporary();
    const context = join(dir, "files");
    mkdirSync(context);
    const program = join(dir, "mail");
    writeFileSync(program, `#!/bin/sh\necho "$2"\nhead -c "$3" /dev/zero | tr "\\0" x\n`);
    chmodSync(program, 0o755);
    const code = `function items(text) { return JSON.parse(text).map((id, i) =>
      ({ id: "row " + i, title: id, body: "cut", detail: id })) }
    function detail(text) { return { body: text.split("\\n")[0] } }`;
    const source = (length: number) => ({
      context,
      empty: false,
      input: select({
        command: JSON.stringify([program, "list"]),
        detail: JSON.stringify([program, "show", "{id}", String(length)]),
      }),
    });
    const good = await entriesOf(source(1), code, '["a","b","c"]', {});
    expect(good.rows.map((row) => row.body)).toEqual(["a", "b", "c"]);
    const live = { good, forms: good.forms };
    await expect(entriesOf(source(1), code, '["new","a","b"]', {}, live)).rejects.toThrow(/moved/);

    const ids = JSON.stringify(Array.from({ length: 36 }, (_, i) => `m${i}`));
    const { rows } = await entriesOf(source(250_000), code, ids, {});
    expect(rows.filter((row) => row.unread)).toHaveLength(4);
    expect(rows.at(-1)).toMatchObject({
      body: "cut",
      unread: expect.stringMatching(/too long together/),
    });
  },
);
