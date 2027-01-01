import { execFile } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, expect, test } from "vite-plus/test";
import { describeDeviceTools, scanDeviceTools } from "../src/tools.ts";

const CLI = join(import.meta.dirname, "../dist/main.mjs");
const root = fs.mkdtempSync(join(tmpdir(), "sowuu-tools-"));
const CANARY_TOKEN = "SECRET-CANARY-TOKEN-99412";
const CANARY_ARG = "--api-key=NEVER-SHOW-THIS";

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

function makeExec(dir: string, name: string, body = "#!/bin/sh\necho ok\n") {
  fs.mkdirSync(dir, { recursive: true });
  const file = join(dir, name);
  fs.writeFileSync(file, body, { mode: 0o755 });
  return file;
}

function makeSkill(base: string, dirName: string, name: string, description: string) {
  const dir = join(base, dirName);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    join(dir, "SKILL.md"),
    `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n# ${name}\n`,
  );
}

test("empty device reports nothing extra and works without sowuu init", async () => {
  const home = join(root, "nils");
  const emptyBin = join(root, "empty-bin");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(emptyBin, { recursive: true });
  const env: NodeJS.ProcessEnv = {
    HOME: home,
    USERPROFILE: home,
    SOWUU_HOME: join(home, ".sowuu"),
    CLAUDE_CONFIG_DIR: join(home, ".claude"),
    CODEX_HOME: join(home, ".codex"),
    PATH: `${emptyBin}:/usr/bin:/bin`,
  };
  const { stdout } = await promisify(execFile)(process.execPath, [CLI, "agents", "tools"], { env });
  expect(stdout).toContain("Nothing extra found");
  expect(stdout).toContain("Left out:");
  expect(stdout).not.toContain("nils");

  const { stdout: jsonOut } = await promisify(execFile)(
    process.execPath,
    [CLI, "--json", "agents", "tools"],
    { env },
  );
  const parsed = JSON.parse(jsonOut);
  expect(parsed.programs).toEqual([]);
  expect(parsed.skills).toEqual([]);
  expect(parsed.connectors).toEqual([]);
});

test("lists names only and never exposes secrets, headers, arguments or usernames", () => {
  const home = join(root, "maren-holm");
  const userBin = join(home, "bin");
  makeExec(userBin, "mail");
  makeExec(userBin, "sowuu"); // plumbing: skipped
  makeExec(userBin, "claude"); // plumbing: skipped
  makeExec(userBin, "mail.old"); // backup: skipped

  makeSkill(
    join(home, ".claude/skills"),
    "kiln-desk",
    "kiln-desk",
    `Manage studio bookings in ${home}/tools/kiln-desk. Second sentence is omitted.`,
  );
  makeSkill(join(home, ".claude/skills"), "sowuu", "sowuu", "Should be omitted.");

  fs.writeFileSync(
    join(home, ".claude.json"),
    JSON.stringify({
      mcpServers: {
        claymail: {
          command: join(home, "tools/claymail-mcp"),
          args: [CANARY_ARG],
          env: { CLAYMAIL_TOKEN: CANARY_TOKEN },
        },
        studiohub: {
          url: `https://hub.example.com/mcp?token=${CANARY_TOKEN}`,
          headers: { Authorization: `Bearer ${CANARY_TOKEN}` },
        },
      },
    }),
  );
  fs.mkdirSync(join(home, ".codex"), { recursive: true });
  fs.writeFileSync(
    join(home, ".codex/config.toml"),
    `[mcp_servers.ledger]
command = "${join(home, "tools/ledger")}"
args = ["${CANARY_ARG}"]

[mcp_servers.ledger.env]
API_KEY = "${CANARY_TOKEN}"

[mcp_servers."quoted-box"]
url = "https://box.example.com/${CANARY_TOKEN}"
`,
  );

  const env: NodeJS.ProcessEnv = {
    HOME: home,
    CLAUDE_CONFIG_DIR: join(home, ".claude"),
    CODEX_HOME: join(home, ".codex"),
    PATH: userBin,
  };
  const tools = scanDeviceTools({ home, env, platform: "darwin" });
  const text = describeDeviceTools(tools);

  expect(tools.programs).toEqual(["mail"]);
  expect(tools.skills).toEqual([
    { name: "kiln-desk", summary: "Manage studio bookings in ~/tools/kiln-desk." },
  ]);
  expect(tools.connectors).toEqual(["claymail", "ledger", "quoted-box", "studiohub"]);

  const combined = text + "\n" + JSON.stringify(tools);
  expect(combined).not.toContain(CANARY_TOKEN);
  expect(combined).not.toContain(CANARY_ARG);
  expect(combined).not.toContain("maren-holm");
  expect(combined).not.toContain("Second sentence");
  expect(combined).not.toContain("CLAYMAIL_TOKEN");
  expect(combined).not.toContain("Authorization");
});

test("crowded developer computer filters system and package managers and stays under 400 words", () => {
  const box = join(root, "crowded");
  const home = join(box, "alex");
  const userBin = join(home, "bin");
  const brewBin = join(box, "opt/homebrew/bin");
  const miseShims = join(home, ".local/share/mise/shims");
  const cargoBin = join(home, ".cargo/bin");
  const gvmBin = join(home, ".gvm/pkgsets/go1.27/global/bin");
  const localShared = join(box, "shared/bin");

  makeExec(userBin, "mail");
  makeExec(userBin, "calendar");
  makeExec(userBin, "ledger");
  // Symlink into Cellar inside a user dir should also be treated as package noise
  const cellar = join(box, "opt/homebrew/Cellar/tool/bin");
  const cellarTarget = makeExec(cellar, "pkg-tool");
  if (process.platform !== "win32") {
    fs.symlinkSync(cellarTarget, join(userBin, "pkg-tool"));
  }
  for (let i = 0; i < 450; i++) makeExec(brewBin, `brew-bin-${i}`);
  for (let i = 0; i < 120; i++) makeExec(miseShims, `shim-${i}`);
  for (let i = 0; i < 20; i++) makeExec(cargoBin, `cargo-tool-${i}`);
  for (let i = 0; i < 10; i++) makeExec(gvmBin, `go-tool-${i}`);
  // Overflow non-package dir (>60 tools) gets folded into packages too
  for (let i = 0; i < 80; i++) makeExec(localShared, `shared-${i}`);

  for (let i = 0; i < 45; i++) {
    makeSkill(
      join(home, ".agents/skills"),
      `skill-${String(i).padStart(2, "0")}`,
      `skill-${String(i).padStart(2, "0")}`,
      `Helps automate workflow number ${i} with many extra details about configuration and formatting. Second sentence omitted.`,
    );
  }
  fs.writeFileSync(
    join(home, ".claude.json"),
    JSON.stringify({
      mcpServers: Object.fromEntries(
        Array.from({ length: 8 }, (_, i) => [`conn-${i}`, { command: "x" }]),
      ),
    }),
  );

  const env: NodeJS.ProcessEnv = {
    HOME: home,
    CLAUDE_CONFIG_DIR: join(home, ".claude"),
    CODEX_HOME: join(home, ".codex"),
    PATH: [userBin, brewBin, miseShims, cargoBin, gvmBin, localShared].join(":"),
  };
  const tools = scanDeviceTools({ home, env, platform: "linux" });
  const text = describeDeviceTools(tools);
  const words = text.split(/\s+/).filter(Boolean).length;

  expect(tools.programs).toEqual(["calendar", "ledger", "mail"]);
  expect(tools.skipped.packages).toBeGreaterThanOrEqual(680);
  expect(tools.connectors).toHaveLength(8);
  expect(words).toBeLessThanOrEqual(400);
  expect(text).toContain("Left out:");
  expect(text).toContain("more skills");
  expect(text).not.toContain("alex");
});

test("handles Windows PATH, PATHEXT, system directories and package roots", () => {
  const winBox = join(root, "win");
  const home = join(winBox, "Users", "tove");
  const winSys = join(winBox, "Windows", "System32");
  const progFiles = join(winBox, "Program Files", "nodejs");
  const userBin = join(home, "bin");
  for (const d of [winSys, progFiles, userBin]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(join(winSys, "cmd.exe"), "");
  fs.writeFileSync(join(progFiles, "node.exe"), "");
  fs.writeFileSync(join(userBin, "mail.exe"), "");
  fs.writeFileSync(join(userBin, "mail.cmd"), ""); // deduplicated with mail.exe
  fs.writeFileSync(join(userBin, "garage.BAT"), "");
  fs.writeFileSync(join(userBin, "notes.txt"), ""); // not in PATHEXT

  const env: NodeJS.ProcessEnv = {
    USERPROFILE: home,
    SystemRoot: join(winBox, "Windows"),
    PATHEXT: ".COM;.EXE;.BAT;.CMD",
    PATH: [userBin, winSys, progFiles].join(";"),
  };
  const tools = scanDeviceTools({ home, env, platform: "win32" });
  expect(tools.programs).toEqual(["garage", "mail"]);
  expect(tools.skipped.system).toBe(1);
  expect(tools.skipped.packages).toBe(1);
});

test("scrubs other drive/escaped user paths and bidi chars, and caps large ~/.local/bin instead of dropping it", () => {
  const home = join(root, "scrub-user");
  const localBin = join(home, ".local/bin");
  for (let i = 0; i < 70; i++) makeExec(localBin, `tool-${String(i).padStart(2, "0")}`);
  makeSkill(
    join(home, ".agents/skills"),
    "paths",
    "/Users/bob/skill",
    "Reads D:\\Users\\alice\\cfg, C:\\\\Users\\\\carol\\\\a and /Users/bob/x \u202esafe.",
  );
  fs.writeFileSync(
    join(home, ".claude.json"),
    JSON.stringify({ mcpServers: { "/Users/bob/mcp": { command: "x" } } }),
  );
  const env: NodeJS.ProcessEnv = {
    HOME: home,
    CLAUDE_CONFIG_DIR: join(home, ".claude"),
    CODEX_HOME: join(home, ".codex"),
    PATH: localBin,
  };
  const tools = scanDeviceTools({ home, env, platform: "darwin" });
  const text = describeDeviceTools(tools);
  expect(tools.programs).toHaveLength(30);
  expect(tools.morePrograms).toBe(40);
  expect(text).toContain("(+40 more)");
  expect(text).not.toContain("alice");
  expect(text).not.toContain("bob");
  expect(text).not.toContain("carol");
  expect(text).not.toContain("\u202e");
});
