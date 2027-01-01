import { execFile } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, test } from "vite-plus/test";

const dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "sources ")));
const home = join(dir, "home");
const root = join(dir, "files");
const cli = join(import.meta.dirname, "../dist/main.mjs");
const env = { ...process.env, HOME: dir, USERPROFILE: dir, SOWUU_HOME: home };
const run = async (...args: string[]) =>
  (await promisify(execFile)(process.execPath, [cli, ...args], { cwd: dir, env })).stdout.trim();
const script = (name: string, ...args: string[]) =>
  run(
    "run",
    join(root, "skills/personal-sources/scripts", name + ".ts"),
    "--name",
    "pond",
    ...args,
  );

beforeAll(async () => {
  await run("init", "--root", root, "--name", "Studio");
});
afterAll(async () => {
  await run("daemon", "stop");
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

test("even a preview needs permission to run a program or use a key", async () => {
  const marker = join(dir, "started");
  const command = JSON.stringify([
    process.execPath,
    "-e",
    "require('node:fs').writeFileSync(process.argv[1], 'ran'); console.log('Oak,35')",
    marker,
  ]);
  const preview = (...args: string[]) => script("try", "--command", command, ...args);
  await expect(preview()).rejects.toThrow("--approved");
  expect(fs.existsSync(marker)).toBe(false);
  await expect(script("try", "--url", "https://club.example", "--header", "X-Key")).rejects.toThrow(
    "Ask before using a key. After the person agrees, pass --approved.",
  );
  expect(await preview("--approved")).toContain("Oak,35");
  expect(fs.existsSync(marker)).toBe(true);
  await script("forget");
});

test("a named file needs no further yes, the preview is pinned, and a normal subscription keeps the last good entries", async () => {
  const file = join(dir, "pond.csv");
  const reader = join(dir, "pond.js");
  const first = "name,cm\nReed,25\nOak,35\na-2,5\n";
  const code = `function items() {return csv().map(r=>({id:r.name,title:r.name,body:r.cm+" cm"}))}`;
  fs.writeFileSync(file, first);
  fs.writeFileSync(reader, code);
  const trial = await script("try", "--file", file, "--reader", reader);
  expect(trial).toContain("25 cm");
  expect(await run("ls", "personal-source")).toBe("");
  const token = trial.match(/Preview: (\S+)/)![1]!;
  await expect(script("keep", "--preview", "wrong")).rejects.toThrow(/preview/);
  fs.writeFileSync(reader, "throw Error('not in the preview');");
  const command = await script("keep", "--preview", token);
  expect(command).toContain("sowuu auto add personal-sources/file name=pond");
  const sub = await run("sub", "add", "personal-sources/file", "name=pond", "--every", "1800");
  const id = sub.match(/Subscribed: (\w+)/)![1]!;
  await run("sub", "run", id);
  expect(await run("sub", "run", id)).toContain("Nothing new");
  const [state] = JSON.parse(await run("--json", "sub", "ls"));
  expect(state).toMatchObject({ here: true, interval: 1800, params: { name: "pond" } });
  const list = async () =>
    JSON.parse(await run("--json", "ls", "personal-source")) as {
      uri: string;
      title: string;
      gone?: boolean;
    }[];
  const saved = (await list()).find((r) => r.title === "Reed")!;
  const { device } = JSON.parse(fs.readFileSync(join(home, "config.json"), "utf8"));
  expect(saved.uri).toMatch(
    new RegExp(`/personal-source/pond-${device.id.slice(0, 4)}/reed-[0-9a-f]{10}$`),
  );
  expect((await list()).map((r) => r.uri)).toContain(saved.uri.replace(/reed-.*/, "a-2"));
  expect(await run("read", saved.uri)).toContain("25 cm");
  fs.writeFileSync(file, "name,cm\nReed,26\nPine,20\na-2,5\n");
  await run("sub", "run", id);
  const after = await run("read", saved.uri);
  expect(after).toContain("26 cm");
  expect(after).toContain("original/");
  expect((await list()).find((r) => r.title === "Oak")?.gone).toBe(true);
  fs.writeFileSync(file, "name,mm\nReed,500\nPine,250\n");
  await expect(run("sub", "run", id)).rejects.toThrow();
  expect(await run("read", saved.uri)).toContain("26 cm");
  const sample = `${root.replaceAll("\\", "/")}/skills/personal-sources/scripts/sample.ts`;
  const hint = `sowuu run "${sample}" --name pond`;
  for (const list of ["status", "auto"])
    expect((await run(list)).replaceAll(/\n +/g, "\n")).toContain(
      `Your agent can repair it with:\n${hint}`,
    );
  const stale = await run("read", saved.uri);
  expect(stale.split("\n")).toContain(`  ${hint}`);
  expect(stale).toContain('"File · pond" may be old');
  expect(await run("status")).toContain("File · pond: The file has changed.");
  expect(stale).toContain("last up to date");
  expect(JSON.parse(await run("--json", "status"))).toMatchObject({
    needs: [],
    retrying: [{ id }],
  });
  // A source that has never succeeded says so instead of reporting the failure time.
  const { id: neverId } = JSON.parse(
    await run("--json", "sub", "add", "personal-sources/file", "name=missing-feed"),
  );
  await expect(run("sub", "run", neverId)).rejects.toThrow();
  expect(await run("status")).toContain("(never up to date)");
  await run("sub", "rm", neverId);
  fs.writeFileSync(file, first);
  await run("sub", "run", id);
  expect(await script("sample")).toContain("No failed input saved");
  expect(await run("status")).not.toContain(hint);
  expect(await run("read", saved.uri)).toContain("25 cm");
  fs.writeFileSync(file, "name,mm\nReed,500\nPine,250\n");
  await expect(run("sub", "run", id)).rejects.toThrow();
  fs.writeFileSync(file, "name,mm\nReed,900\nPine,250\n");
  await expect(run("sub", "run", id)).rejects.toThrow();
  expect(JSON.parse(await run("--json", "status"))).toMatchObject({
    needs: [{ id, message: "The file has changed. Ask one of your agents to repair it." }],
    retrying: [],
  });
  const draft = join(dir, "fix.js");
  const samples = await script("sample", "--out", draft);
  expect(samples).toContain("Reed,500");
  expect(samples).not.toContain("Reed,900");
  expect(fs.readFileSync(draft, "utf8")).toBe(code);
  expect(samples).toContain(JSON.stringify(file));
  fs.unlinkSync(file);
  const fix = (count = "2") => script("repair", "--reader", draft, "--expect", count);
  fs.writeFileSync(draft, code.replace("r.name,title", "r.name+'x',title"));
  await expect(fix()).rejects.toThrow(/exactly/);
  fs.writeFileSync(draft, code.replace("r.cm+", "(r.cm ?? r.mm/10)+"));
  await expect(fix("3")).rejects.toThrow(/Expected 3/);
  expect(await script("sample")).toBe(samples);
  expect(await fix()).toContain("Both samples passed");
  await run("sub", "run", id);
  expect(await run("read", saved.uri)).toContain("50 cm");
  expect(await script("sample")).toContain("No failed input saved");
  await expect(fix()).rejects.toThrow(/No failed input/);
  fs.writeFileSync(file, first);
  await run("sub", "run", id);
  expect(await run("read", saved.uri)).toContain("25 cm");
  fs.unlinkSync(file);
  await expect(run("sub", "run", id)).rejects.toThrow();
  expect(await script("sample")).toMatch(/conversion is not the cause: .*no such file/);
  fs.writeFileSync(file, first);
  await run("sub", "run", id);
  expect(await script("sample")).toContain("No failed input saved");

  await run("sub", "set", id, "--pause");
  // The name has it already, as in the app.
  const row = await run("sub", "ls");
  expect(row).toMatch(/ · pond" {2}personal-sources\/file {2}paused/);
  expect(row).toContain(`Resume or remove one: \`sowuu auto resume ${id}\``);
  expect(row).not.toContain("name=pond");
  await run("sub", "set", id, "--resume");
  expect(await script("forget")).toContain("Forgot pond");
  const kept = fs.readFileSync(join(home, "extension-data/personal-sources/sources.db"), "latin1");
  expect(kept).not.toContain("Reed");
  await expect(run("sub", "run", id)).rejects.toThrow();
  expect(await run("status")).toContain("has not been approved on this device");
  expect(JSON.parse(await run("--json", "status")).needs).toMatchObject([
    { id, kind: "unavailable", hint: "sowuu skills personal-sources" },
  ]);
  expect(await run("read", saved.uri)).toContain("25 cm");
});

test("--detail caches unchanged entries, visibly marks failed reads, retries them, and supports multiple lists of one program", async () => {
  const statePath = join(dir, "box-state.json");
  const logPath = join(dir, "box-calls.log");
  const binPath = join(dir, "box-cli.mjs");
  const writeState = (data: object) => fs.writeFileSync(statePath, JSON.stringify(data));
  writeState({
    failShow: ["m2"],
    contacts: [{ id: "c1", name: "Per", phone: "0123" }],
    messages: [
      { id: "m1", title: "Bike", summary: "short… (cut)", full: "Full bike note 65 EUR" },
      { id: "m2", title: "Cake", summary: "order… (cut)", full: "Full cake price 42.00" },
    ],
  });
  fs.writeFileSync(
    binPath,
    `import * as fs from "node:fs";
const [cmd, kind, id] = process.argv.slice(2);
const s = JSON.parse(fs.readFileSync(${JSON.stringify(statePath)}, "utf8"));
fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify([cmd, kind, id ?? null]) + "\\n");
if (cmd === "list" && kind === "contacts") console.log(JSON.stringify(s.contacts));
else if (cmd === "list" && kind === "messages") console.log(JSON.stringify(s.messages.map(m => ({ id: m.id, title: m.title, text: m.summary, ...(m.extra ? { extra: m.extra } : {}) }))));
else if (cmd === "show" && kind === "messages") {
  if (s.failShow.includes(id)) { console.error("temporary outage"); process.exit(1); }
  const found = s.messages.find(m => m.id === id);
  if (!found) process.exit(1);
  console.log(JSON.stringify({ id: found.id, title: found.title, text: found.full }));
}`,
  );
  const readerFile = join(dir, "box.js");
  fs.writeFileSync(
    readerFile,
    `function items() {
  const [cRaw, mRaw] = outputs();
  const out = [];
  for (const c of JSON.parse(cRaw)) out.push({ id: "c-" + c.id, title: c.name, body: c.phone, detail: false });
  for (const m of JSON.parse(mRaw)) {
    const full = detail(m.id) ? JSON.parse(detail(m.id)) : m;
    out.push({ id: m.id, title: m.title, body: full.text, detail: m.id });
  }
  return out;
}`,
  );
  const runBox = (name: string, ...args: string[]) =>
    run(
      "run",
      join(root, "skills/personal-sources/scripts", name + ".ts"),
      "--name",
      "box",
      ...args,
    );
  const command = JSON.stringify([
    [process.execPath, binPath, "list", "contacts"],
    [process.execPath, binPath, "list", "messages"],
  ]);
  const detail = JSON.stringify([process.execPath, binPath, "show", "messages", "{id}"]);
  const trial = await runBox(
    "try",
    "--command",
    command,
    "--detail",
    detail,
    "--approved",
    "--reader",
    readerFile,
  );
  expect(trial).toContain("Full bike note 65 EUR");
  expect(trial).toContain("Incomplete: could not read full entry");
  const token = trial.match(/Preview: (\S+)/)![1]!;
  await runBox("keep", "--preview", token);
  const sub = await run("sub", "add", "personal-sources/program", "name=box");
  const id = sub.match(/Subscribed: (\w+)/)![1]!;
  await run("sub", "run", id);

  const list = async () =>
    JSON.parse(await run("--json", "ls", "personal-source")) as { uri: string; title: string }[];
  const m1 = (await list()).find((r) => r.title === "Bike")!;
  const m2 = (await list()).find((r) => r.title === "Cake")!;
  const c1 = (await list()).find((r) => r.title === "Per")!;
  expect(await run("read", c1.uri)).toContain("0123");
  expect(await run("read", m1.uri)).toContain("Full bike note 65 EUR");
  expect(await run("read", m1.uri)).not.toContain("Incomplete");
  const m2Before = await run("read", m2.uri);
  expect(m2Before).toContain("Incomplete: could not read full entry");
  expect(m2Before).toContain("incomplete: true");
  expect(m2Before).toContain("order… (cut)");

  // Clear call log, recover m2, and run again: m1 must be cached (NOT re-fetched), m2 retried and completed!
  fs.writeFileSync(logPath, "");
  writeState({
    failShow: [],
    contacts: [{ id: "c1", name: "Per", phone: "0123" }],
    messages: [
      { id: "m1", title: "Bike", summary: "short… (cut)", full: "Full bike note 65 EUR" },
      { id: "m2", title: "Cake", summary: "order… (cut)", full: "Full cake price 42.00" },
      { id: "m3", title: "New", summary: "new… (cut)", full: "Ref BLUE-774" },
    ],
  });
  await run("sub", "run", id);
  const calls = fs
    .readFileSync(logPath, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as [string, string, string | null]);
  const showIds = calls
    .filter(([cmd]) => cmd === "show")
    .map(([, , showId]) => showId ?? "")
    .sort((a, b) => a.localeCompare(b));
  expect(showIds).toEqual(["m2", "m3"]); // m1 cached! c1 skipped (detail: false)!

  const m2After = await run("read", m2.uri);
  expect(m2After).toContain("Full cake price 42.00");
  expect(m2After).not.toContain("Incomplete");
  const m3 = (await list()).find((r) => r.title === "New")!;
  expect(await run("read", m3.uri)).toContain("Ref BLUE-774");

  // Changed summary for m1 re-fetches --detail without re-fetching unchanged m2/m3
  fs.writeFileSync(logPath, "");
  writeState({
    failShow: [],
    contacts: [{ id: "c1", name: "Per", phone: "0123" }],
    messages: [
      { id: "m1", title: "Bike", summary: "edited… (cut)", full: "Updated bike note 70 EUR" },
      { id: "m2", title: "Cake", summary: "order… (cut)", full: "Full cake price 42.00" },
      { id: "m3", title: "New", summary: "new… (cut)", full: "Ref BLUE-774" },
    ],
  });
  await run("sub", "run", id);
  const calls2 = fs
    .readFileSync(logPath, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as [string, string, string | null]);
  expect(calls2.filter(([cmd]) => cmd === "show").map(([, , sid]) => sid)).toEqual(["m1"]);
  expect(await run("read", m1.uri)).toContain("Updated bike note 70 EUR");

  // Offline repair with --detail replays both last-good and failed samples using saved details
  writeState({
    failShow: [],
    contacts: [{ id: "c1", name: "Per", phone: "0123" }],
    messages: [
      {
        id: "m1",
        title: "Bike",
        summary: "edited… (cut)",
        full: "Updated bike note 70 EUR",
        extra: 1,
      },
      { id: "m2", title: "Cake", summary: "order… (cut)", full: "Full cake price 42.00", extra: 1 },
    ],
  });
  await expect(run("sub", "run", id)).rejects.toThrow();
  const fixFile = join(dir, "box-fix.js");
  const sampled = await runBox("sample", "--out", fixFile);
  expect(sampled).toContain("Last good details");
  expect(sampled).toContain("First failed details");
  expect(await runBox("repair", "--reader", fixFile, "--expect", "3")).toContain(
    "Both samples passed",
  );
  await run("sub", "run", id);
  expect(await run("read", m1.uri)).toContain("Updated bike note 70 EUR");

  // Repair when Pass 1 fails (so failed.details is absent) must mark changed/new rows Incomplete, never silent cut/stale text
  writeState({
    failShow: [],
    contacts: [{ id: "c1", name: "Per", phone: "0123" }],
    messages: [
      {
        id: "m1",
        title: "Bike",
        summary: "edited… (cut)",
        full: "Updated bike note 70 EUR",
        extra: 1,
      },
      {
        id: "m2",
        title: "Cake",
        summary: "changed-summary… (cut)",
        full: "Fresh cake text 99.00",
        extra: 1,
      },
      {
        id: "m4",
        title: "Fresh",
        summary: "cut-summary… (cut)",
        full: "Fresh m4 full text",
        extra: 1,
      },
    ],
  });
  // Make the saved list break Pass 1 by replacing the contacts shape so listTargets fails before fetching details
  fs.writeFileSync(
    statePath,
    JSON.stringify({
      failShow: [],
      contacts: { wrapped: [{ id: "c1", name: "Per", phone: "0123" }] },
      messages: [
        {
          id: "m1",
          title: "Bike",
          summary: "edited… (cut)",
          full: "Updated bike note 70 EUR",
          extra: 1,
        },
        {
          id: "m2",
          title: "Cake",
          summary: "changed-summary… (cut)",
          full: "Fresh cake text 99.00",
          extra: 1,
        },
        {
          id: "m4",
          title: "Fresh",
          summary: "cut-summary… (cut)",
          full: "Fresh m4 full text",
          extra: 1,
        },
      ],
    }),
  );
  await expect(run("sub", "run", id)).rejects.toThrow();
  const fix2 = join(dir, "box-fix2.js");
  fs.writeFileSync(
    fix2,
    `function items() {
      const [contactsRaw, msgsRaw] = outputs();
      const parsedContacts = JSON.parse(contactsRaw);
      const contacts = Array.isArray(parsedContacts) ? parsedContacts : parsedContacts.wrapped;
      const out = [];
      for (const c of contacts) out.push({ id: "c-" + c.id, title: c.name, body: c.phone, detail: false });
      for (const m of JSON.parse(msgsRaw)) {
        const full = detail(m.id) ? JSON.parse(detail(m.id)) : m;
        out.push({ id: m.id, title: m.title, body: full.text, detail: m.id });
      }
      return out;
    }`,
  );
  await runBox("repair", "--reader", fix2, "--expect", "4");
  await run("sub", "run", id); // apply repaired pending sample offline
  const m2Repaired = await run("read", m2.uri);
  expect(m2Repaired).toContain("[Incomplete:");
  expect(m2Repaired).toContain("changed-summary… (cut)");
  expect(m2Repaired).not.toContain("Full cake price 42.00"); // never stale cached text
  const m4 = (await list()).find((r) => r.title === "Fresh")!;
  expect(await run("read", m4.uri)).toContain("[Incomplete:");
  // Unchanged m1 keeps its cached detail cleanly
  expect(await run("read", m1.uri)).toContain("Updated bike note 70 EUR");
  expect(await run("read", m1.uri)).not.toContain("[Incomplete:");
  // Second live check fetches missing details and clears Incomplete
  await run("sub", "run", id);
  expect(await run("read", m2.uri)).toContain("Fresh cake text 99.00");
  expect(await run("read", m2.uri)).not.toContain("[Incomplete:");
  expect(await run("read", m4.uri)).toContain("Fresh m4 full text");
  expect(await run("read", m4.uri)).not.toContain("[Incomplete:");

  await run("sub", "rm", id);
  await runBox("forget");
});
