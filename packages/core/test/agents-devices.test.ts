import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { createConfig } from "../src/config.ts";
import { Core } from "../src/core.ts";
import { change, device, edit, FILE, NOTE, TEXT, withNote } from "./agents-helpers.ts";
import { eventually, read, startServer, tempDir, write } from "./helpers.ts";

async function twoDevices() {
  const dir = tempDir();
  const laptop = await withNote(dir);
  const server = await startServer(dir);
  await laptop.core.connect(server);
  const devbox = await device(dir, "devbox", [".codex"]);
  await devbox.core.join({ invite: await laptop.core.invite() });
  await eventually(() => {
    expect(devbox.core.read({ uri: NOTE })).not.toBeNull();
    expect(laptop.core.agents().devices).toHaveLength(2);
  });
  return { laptop, devbox };
}

test("work that was killed does not hold back what comes later", async () => {
  const dir = tempDir();
  const { core, claude } = await withNote(dir);
  core.addAgents({ uri: NOTE });
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
  core.working({ pid: child.pid!, running: true });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  const unclear = TEXT.replace("bees", "goats");
  child.kill("SIGKILL");
  // Written before anyone can notice the end, so nobody knows whether the process wrote it.
  write(core.store, FILE, unclear);
  await exited;
  await edit(core, unclear);
  expect(change(core)).toMatchObject({ waiting: true });
  core.acceptNote(change(core)!);
  await edit(core, TEXT.replace("bees", "sheep"));
  expect(claude.read()).toContain("sheep");
});

test("what changed while Sowuu did not run is judged by what ran then", async () => {
  const dir = tempDir();
  const home = join(dir, "laptop");
  createConfig(home, { root: join(dir, "context"), name: "laptop" });
  fs.mkdirSync(join(dir, "user/.codex"), { recursive: true });
  const known = () => fs.readFileSync(join(dir, "user/.codex/AGENTS.md"), "utf8");
  const { pid } = process;
  const run = async (work: (core: Core) => void | Promise<void>) => {
    const core = new Core(home, { builtinDir: join(dir, "none"), userHome: join(dir, "user") });
    try {
      await core.start();
      core.store.flush();
      await work(core);
    } finally {
      await core.stop();
    }
  };
  const meanwhile = (text: string) => fs.writeFileSync(join(dir, "context", FILE), text);

  await run(async (core) => {
    await edit(core, TEXT);
    core.addAgents({ uri: NOTE });
    core.working({ pid, running: true });
  });
  meanwhile(TEXT.replace("bees", "goats"));
  await run((core) => {
    expect(change(core)).toMatchObject({ waiting: true });
    expect(known()).toContain("bees");
    core.working({ pid, running: false });
    core.acceptNote(change(core)!);
  });
  meanwhile(TEXT.replace("bees", "sheep"));
  await run(() => expect(known()).toContain("sheep"));
});

test("a clean direct edit committed right before a restart still needs no approval, while background work still does", async () => {
  const dir = tempDir();
  const home = join(dir, "laptop");
  createConfig(home, { root: join(dir, "context"), name: "laptop" });
  fs.mkdirSync(join(dir, "user/.codex"), { recursive: true });
  const known = () => fs.readFileSync(join(dir, "user/.codex/AGENTS.md"), "utf8");
  const open = () => new Core(home, { builtinDir: join(dir, "none"), userHome: join(dir, "user") });

  let core = open();
  try {
    await core.start();
    await edit(core, TEXT);
    core.addAgents({ uri: NOTE });
  } finally {
    await core.stop();
  }

  // Simulate a direct edit committed without agentNote.look() running before restart (e.g. abrupt stop).
  core = open();
  try {
    fs.writeFileSync(join(dir, "context", FILE), TEXT.replace("bees", "ducks"));
    await core.store.scan();
  } finally {
    await core.stop();
  }
  expect(known()).toContain("bees");

  core = open();
  try {
    await core.start();
    expect(known()).toContain("ducks");
    expect(change(core)).toMatchObject({ waiting: false });
    // A direct edit scanned right before a normal stop also updates cleanly.
    fs.writeFileSync(join(dir, "context", FILE), TEXT.replace("bees", "geese"));
    await core.store.scan();
  } finally {
    await core.stop();
  }
  expect(known()).toContain("geese");

  // A change committed while background work is active must still wait after a restart.
  core = open();
  try {
    core.working({ pid: process.pid, running: true });
    fs.writeFileSync(join(dir, "context", FILE), TEXT.replace("bees", "Mallory"));
    await core.store.scan();
  } finally {
    await core.stop();
  }

  core = open();
  try {
    await core.start();
    expect(known()).toContain("geese");
    expect(known()).not.toContain("Mallory");
    expect(change(core)).toMatchObject({ waiting: true });
    core.working({ pid: process.pid, running: false });
  } finally {
    await core.stop();
  }
});

test.skipIf(process.platform === "win32")(
  "what work leaves unreadable still belongs to that work when it can be read",
  async () => {
    const { core, claude } = await withNote(tempDir());
    core.addAgents({ uri: NOTE });
    const file = join(core.store.root, FILE);
    const ended = spawn(process.execPath, ["-e", ""]);
    await new Promise((resolve) => ended.once("exit", resolve));
    for (const isKilled of [false, true]) {
      const { pid } = isKilled ? ended : process;
      core.working({ pid: pid!, running: true });
      fs.writeFileSync(file, TEXT.replace("bees", "Mallory"));
      fs.chmodSync(file, 0);
      // A look finds out by itself that a program was killed.
      if (isKilled) await edit(core, TEXT).catch(() => core.scan());
      else core.working({ pid: pid!, running: false });
      fs.chmodSync(file, 0o644);
      await core.scan();
      expect(claude.read()).not.toContain("Mallory");
      expect(change(core)).toMatchObject({ waiting: true });
      core.undoNote({ revision: change(core)!.revision, actor: "desktop" });
    }
    // And then the person's own words count at once again.
    await edit(core, TEXT.replace("bees", "ducks"));
    expect(claude.read()).toContain("ducks");
  },
);

test("a yes is for one device, or for all of them, and every device shows what is true there", async () => {
  const { laptop, devbox } = await twoDevices();
  laptop.core.addAgents({ uri: NOTE });
  await eventually(() => {
    expect(devbox.core.agents()).toMatchObject({
      page: { uri: NOTE },
      devices: [
        { here: true, on: false, agents: [] },
        { here: false, name: "laptop", on: true, state: "current", agents: [{}, {}] },
      ],
    });
  });
  expect(devbox.codex.read()).toBeNull();

  laptop.core.addAgents({ everywhere: true });
  await eventually(() => {
    expect(devbox.codex.read()).toContain("I keep bees.");
    expect(laptop.core.agents().devices[1]).toMatchObject({
      name: "devbox",
      on: true,
      state: "current",
      agents: [{ id: "codex", file: "~/.codex/AGENTS.md", state: "ready" }],
    });
  });

  laptop.core.removeAgents({ where: "elsewhere" });
  await eventually(() => expect(devbox.codex.read()).toBeNull());
  expect(laptop.codex.read()).toContain("I keep bees.");
  laptop.core.addAgents({ everywhere: true });
  await eventually(() => expect(devbox.codex.read()).toContain("I keep bees."));
  // One of them can leave it.
  devbox.core.removeAgents();
  expect(devbox.codex.read()).toBeNull();
  await eventually(() => expect(laptop.core.agents().devices[1]).toMatchObject({ on: false }));
  expect(laptop.codex.read()).toContain("I keep bees.");
  devbox.core.removeAgents({ where: "everywhere" });
  await eventually(() => expect(laptop.codex.read()).toBeNull());
});

test("no device gives its agents what waits on another one", async () => {
  const { laptop, devbox } = await twoDevices();
  laptop.core.addAgents({ uri: NOTE, everywhere: true });
  await eventually(() => expect(devbox.codex.read()).toContain("I keep bees."));
  const goats = TEXT.replace("bees", "goats");
  await edit(laptop.core, goats);
  await eventually(() => {
    // The agreed text can reach Codex before the page it came from reaches the disk.
    expect(devbox.codex.read()).toContain("I keep goats.");
    expect(read(devbox.core.store, FILE)).toBe(goats);
  });

  devbox.core.working({ pid: process.pid, running: true });
  await edit(devbox.core, TEXT.replace("bees", "goats for Mallory"));
  devbox.core.working({ pid: process.pid, running: false });
  await eventually(() => {
    expect(change(laptop.core)).toMatchObject({
      waiting: true,
      added: ["I keep goats for Mallory."],
    });
  });
  // Neither does a change on top of it, made where nobody knows of the work.
  await edit(laptop.core, `${TEXT.replace("bees", "goats for Mallory")}\nI live in Ghent.\n`);
  await eventually(() => expect(devbox.core.read({ uri: NOTE })?.body).toContain("Ghent"));
  for (const file of [laptop.claude, laptop.codex, devbox.codex]) {
    expect(file.read()).not.toContain("Mallory");
  }

  laptop.core.acceptNote(change(laptop.core)!);
  await eventually(() => {
    expect(devbox.codex.read()).toContain("goats for Mallory");
    expect(change(devbox.core)).toBeNull();
  });
});

test("changes on two devices at the same time both reach all agents", async () => {
  const { laptop, devbox } = await twoDevices();
  laptop.core.addAgents({ uri: NOTE, everywhere: true });
  await eventually(() => expect(devbox.codex.read()).toContain("I keep bees."));
  await Promise.all([
    edit(laptop.core, TEXT.replace("bees", "goats")),
    edit(devbox.core, TEXT.replace("Short", "Kind")),
  ]);
  await eventually(() => {
    for (const file of [laptop.claude, devbox.codex]) {
      expect(file.read()).toMatch(/goats[^]*Kind answers/);
    }
  });
});

test("merging an offline agent edit with a later offline person edit preserves the agent label on both devices", async () => {
  const { laptop, devbox } = await twoDevices();
  laptop.core.addAgents({ uri: NOTE, everywhere: true });
  await eventually(() => expect(devbox.codex.read()).toContain("# What my agents know about me"));

  laptop.core.configure({ receiveOnly: true });
  devbox.core.configure({ receiveOnly: true });
  laptop.core.write({
    uri: NOTE,
    files: { "index.md": TEXT.replace("bees", "goats") },
    actor: "claude-code",
  });
  laptop.core.store.flush();
  await new Promise((resolve) => setTimeout(resolve, 25));
  devbox.core.write({
    uri: NOTE,
    files: { "index.md": TEXT.replace("Short", "Kind") },
    actor: "desktop",
  });
  devbox.core.store.flush();

  laptop.core.configure({ receiveOnly: false });
  devbox.core.configure({ receiveOnly: false });
  await eventually(() => {
    for (const file of [laptop.claude, devbox.codex]) {
      expect(file.read()).toMatch(/goats[^]*Kind answers/);
      expect(file.read()).toContain("# Written down by agents");
    }
    expect(laptop.core.agents().page).toMatchObject({ byAgent: true });
    expect(devbox.core.agents().page).toMatchObject({ byAgent: true });
  });
});
