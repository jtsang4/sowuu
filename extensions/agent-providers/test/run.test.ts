import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import type { ScriptCall } from "@sowuu/sdk/script";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import script from "../skill/scripts/run.ts";
import zh from "../zh.json" with { type: "json" };

// Programs that take the place of the real ones, and note how they were started.
const onWindows = process.platform === "win32";
const path = process.env.PATH ?? "";
const claudeHome = process.env.CLAUDE_CONFIG_DIR;
const home = tmpdir();
let dir = "";

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(join(home, "agent-providers-")));
  fs.mkdirSync(join(dir, "context/skills/agent-providers"), { recursive: true });
  fs.mkdirSync(join(dir, "bin"));
  // Never the settings of whoever runs the tests.
  process.env.CLAUDE_CONFIG_DIR = join(dir, "claude");
  // Only what is installed here, and what the programs themselves need.
  process.env.PATH = [join(dir, "bin"), dirname(process.execPath)].join(delimiter);
  for (const name of ["claude", "codex", "agy", "pi"]) {
    if (fs.existsSync(join(dirname(process.execPath), name))) process.env.PATH = join(dir, "bin");
  }
});
afterEach(() => {
  process.env.PATH = path;
  if (claudeHome === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = claudeHome;
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** What Codex says about itself. The last one is unknown to us, as after an update. */
const FEATURES = `apps                 stable             true
shell_tool           stable             true
unified_exec         stable             true
web_search_request   deprecated         false
tool_of_tomorrow     under development  true`;

/** `code` sees `args` and `input`. */
function put(name: string, code: string): string {
  const file = join(dir, "bin", name);
  const program = `#!${process.execPath}
const fs = require("fs");
const args = process.argv.slice(2);
if (args[0] === "features") { console.log(${JSON.stringify(FEATURES)}); process.exit(); }
const older = ${JSON.stringify(join(dir, "older"))}, nobody = ${JSON.stringify(join(dir, "nobody"))};
if (args.at(-1) === "--help") {
  const known = "--restricted --strict-mcp-config --tools --permission-mode --permission-prompts --settings --allowedTools --safe-mode --disallowedTools --disable-slash-commands --mcp-config --model";
  if (!fs.existsSync(older)) console.log(known);
  else if (args[1] === "exec") { console.error("error: unexpected argument '--no-subagents' found\\n\\nUsage: codex exec\\n       codex exec <COMMAND>\\n\\nFor more information, try '--help'."); process.exit(2); }
  process.exit();
}
if (args.at(-1) === "status") {
  if (fs.existsSync(nobody)) console.log(args[0] === "auth" ? '{ "loggedIn": false }' : "Not logged in");
  process.exit();
}
if (args[0] === "app-server") {
  const file = ${JSON.stringify(join(dir, "codex.json"))};
  const config = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  // Like the real one, it ends with its input, and then does not answer any more.
  const late = setTimeout(() => console.log(JSON.stringify({ id: 2, result: { config } })), 100);
  process.stdin.on("end", () => { clearTimeout(late); process.exit(); }).resume();
  return;
}
const input = fs.readFileSync(0, "utf8");
const after = (name) => args[args.indexOf(name) + 1];
fs.appendFileSync(${JSON.stringify(join(dir, "calls"))}, JSON.stringify({ name: ${JSON.stringify(name)}, args, input, cwd: process.cwd() }) + "\\n");
${code}`;
  fs.writeFileSync(file, program, { mode: 0o755 });
  return file;
}
const after = (args: string[], name: string) => args[args.indexOf(name) + 1]!;
const calls = () =>
  fs
    .readFileSync(join(dir, "calls"), "utf8")
    .trim()
    .split("\n")
    .map(
      (line) => JSON.parse(line) as { name: string; args: string[]; input: string; cwd: string },
    );

type Input = Parameters<typeof script.run>[0]["input"];
async function run(
  input: Partial<Input>,
  settings: Record<string, string | string[]> = {},
): Promise<string> {
  const lines: string[] = [];
  vi.spyOn(console, "log").mockImplementation((line) => void lines.push(String(line)));
  await script.run({
    input: { minutes: 1, ...input },
    settings: { get: async (name: string) => settings[name] },
    skillDir: join(dir, "context/skills/agent-providers"),
  } as unknown as ScriptCall & { input: Input });
  return lines.join("\n");
}

/** Let the real processes start before the deadline fires, even on a busy machine. */
async function timeOutAfterWrite(file: string, settings: Record<string, string> = {}) {
  const deadline = new AbortController();
  const timer = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal);
  const finished = expect(run({ task: "x", minutes: 0.02 }, settings)).rejects.toThrow(
    "was not done after 0.02 minutes",
  );
  try {
    await vi.waitFor(() => expect(fs.statSync(file).size).toBeGreaterThan(0), 30_000);
    expect(timer).toHaveBeenCalledWith(1200);
  } finally {
    deadline.abort();
    await finished;
  }
}

const CLAUDE = `console.log(JSON.stringify({ is_error: false, result: "Done", structured_output: after("--json-schema") && args.includes("--json-schema") ? { path: "a" } : undefined }));`;
const CODEX = `fs.writeFileSync(after("--output-last-message"), args.includes("--output-schema") ? fs.readFileSync(after("--output-schema"), "utf8") : "Done\\n");`;

test.skipIf(onWindows)(
  "the first installed agent works with limited rights by default",
  async () => {
    put("codex", CODEX);
    put("claude", CLAUDE);
    expect(await run({ task: "Find it" })).toBe("Done");
    const [call] = calls();
    expect(call).toMatchObject({ name: "claude", cwd: join(dir, "context") });
    expect(call!.input).toMatch(/^\[sowuu:background\]\n[\s\S]*Your task:\n\nFind it$/);
    expect(call!.input).toContain("ask for consent");
    expect(call!.input).toContain("search and read the files");
    expect(call!.args).not.toContain("--dangerously-skip-permissions");
    expect(call!.args).toEqual(
      expect.arrayContaining(["--safe-mode", "--restricted", "--strict-mcp-config"]),
    );
    expect(call!.args.join(" ")).toContain("--tools Read,Glob,Grep,Edit,Write");
    // Nothing is allowed but changes of content.
    expect(call!.args.join(" ")).toContain("--permission-mode dontAsk --permission-prompts none");
    expect(after(call!.args, "--allowedTools")).toBe("Edit(personal/**)");
    const { permissions } = JSON.parse(after(call!.args, "--settings"));
    expect(permissions.deny).toEqual(
      expect.arrayContaining(["Edit(.*)", "Edit(CLAUDE.md)", "Edit(AGENTS.md)"]),
    );
    expect(call!.args).toContain("--no-session-persistence");
    // The sandbox of an agent may not be able to create the only place where it can write.
    expect(fs.existsSync(join(dir, "context/personal"))).toBe(true);
    // Others on the computer can see the arguments.
    expect(call!.args.join(" ")).not.toContain("Find it");
  },
);

test.skipIf(onWindows)(
  "the caller can limit a full device default or ask for full rights once",
  async () => {
    put("claude", CLAUDE);
    put("codex", CODEX);
    await run({ task: "x", rights: "full" }, { rights: "limited" });
    const full = calls()[0]!;
    expect(full.args).toContain("--dangerously-skip-permissions");
    expect(full.args).not.toContain("--restricted");
    expect(full.input).not.toContain("ask for consent");

    await run({ task: "x", rights: "limited" }, { agent: "codex", rights: "full" });
    const limited = calls()[1]!;
    expect(limited.input).toContain("ask for consent");
    expect(limited.args).not.toContain("--dangerously-bypass-approvals-and-sandbox");
    expect(limited.args.slice(0, 2)).toEqual(["--no-daemon", "exec"]);
    expect(limited.args).toContain("--no-subagents");
    expect(limited.args).toContain("--ignore-user-config");
    expect(limited.args).toContain("--ignore-rules");
    expect(limited.args.join(" ")).toContain("--web-search cached");
    // All is off but what is known to stay inside the limits.
    const disabled = limited.args.filter((_, i) => limited.args[i - 1] === "--disable");
    expect(disabled).toEqual(["apps", "web_search_request", "tool_of_tomorrow"]);
    expect(limited.args).toEqual(
      expect.arrayContaining([
        'approval_policy="never"',
        "allow_login_shell=false",
        'default_permissions="sowuu"',
        "permissions.sowuu.network.enabled=false",
      ]),
    );
    const files = limited.args.find((arg) => arg.startsWith("permissions.sowuu.filesystem="))!;
    expect(files).toContain('{":root"="read",":project_roots"={"."="read","personal"="write",');
    for (const name of [".*", ".*/**", "CLAUDE.md", "AGENTS.md"]) {
      expect(files).toContain(`"personal/**/${name}"="none"`);
    }
  },
);

test.skipIf(onWindows)(
  "only the person's exceptions for this agent go to a limited run",
  async () => {
    put("claude", CLAUDE);
    put("codex", CODEX);
    const claudeMcp = '{"mcpServers":{"inbox":{"command":"mailbox"}}}';
    const codexMcp =
      'mcp_servers.inbox={command="mailbox",enabled_tools=["lookup"],default_tools_approval_mode="approve"}';
    const settings = { claudeMcp, claudeAllow: ["mcp__inbox__lookup"], codexMcp };
    await run({ task: "x" }, settings);
    const claude = calls()[0]!.args;
    expect(claude).toContain("--restricted");
    expect(claude).toContain("--strict-mcp-config");
    expect(claude).not.toContain("--safe-mode");
    expect(JSON.parse(after(claude, "--settings"))).toMatchObject({ disableAllHooks: true });
    expect(claude.join(" ")).toContain("--mcp-config " + claudeMcp);
    expect(claude.join(" ")).toContain("--allowedTools Edit(personal/**) mcp__inbox__lookup --");
    expect(claude).not.toContain(codexMcp);
    await run({ task: "x" }, { ...settings, agent: "codex" });
    expect(calls()[1]!.args.join(" ")).toContain("-c " + codexMcp);
    expect(calls()[1]!.args).not.toContain(claudeMcp);
    await expect(run({ task: "x" }, { ...settings, claudeMcp: "file" })).rejects.toThrow(
      "claudeMcp",
    );
    await expect(run({ task: "x" }, { ...settings, claudeAllow: ["Bash"] })).rejects.toThrow(
      "claudeAllow",
    );
    await expect(
      run({ task: "x" }, { agent: "codex", codexMcp: "sandbox_mode=disable" }),
    ).rejects.toThrow("codexMcp");
    const everyTool = 'mcp_servers.inbox={command="mailbox"}';
    await expect(run({ task: "x" }, { agent: "codex", codexMcp: everyTool })).rejects.toThrow(
      "enabled_tools",
    );
    expect(calls()).toHaveLength(2);
  },
);

test.skipIf(onWindows)("limited runs refuse a directory that is not content", async () => {
  put("claude", CLAUDE);
  put("codex", CODEX);
  const inside = join(dir, "context/personal/note");
  const hidden = join(inside, ".claude");
  fs.mkdirSync(hidden, { recursive: true });
  const link = join(inside, "outside");
  fs.symlinkSync(dir, link);
  // What is in `skills` tells later agents what to do.
  for (const directory of [link, dir, hidden, join(dir, "context/skills/agent-providers")]) {
    await expect(run({ task: "x", directory })).rejects.toThrow("--directory must be");
  }
  await run({ task: "x", directory: inside });
  await run({ task: "x", directory: inside }, { agent: "codex" });
  await run({ task: "x", directory: join(dir, "context") });
  await run({ task: "x", directory: dir, rights: "full" });
  const [claude, codex, root, full] = calls();
  expect(calls().map(({ cwd }) => cwd)).toEqual([inside, inside, join(dir, "context"), dir]);
  expect(after(claude!.args, "--allowedTools")).toBe("Edit(**)");
  expect(codex!.args.join(" ")).toContain('":project_roots"={"."="write","**/.*"="none"');
  // The user's own words are only in the root. Further down, such a file is content.
  const words = "The user wrote it for you";
  expect([claude, root, full].map((call) => call!.input.includes(words))).toEqual([
    false,
    true,
    false,
  ]);
});

test.skipIf(onWindows)(
  "an older agent that does not know the limits has to be updated",
  async () => {
    put("claude", `console.error("error: unknown option '--restricted'"); process.exit(1)`);
    put(
      "codex",
      `console.error("error: unexpected argument '--no-subagents' found"); process.exit(2)`,
    );
    for (const agent of ["claude-code", "codex"]) {
      const failure = run({ task: "x" }, { agent });
      await expect(failure).rejects.toThrow("Update it");
      await expect(failure).rejects.toMatchObject({ name: "Unavailable" });
    }
  },
);

test.skipIf(onWindows)("Codex does not start if it does not say what it can do", async () => {
  const program = put("codex", CODEX);
  fs.writeFileSync(program, fs.readFileSync(program, "utf8").replaceAll("shell_tool", "other"));
  const started = run({ task: "x" }, { agent: "codex" });
  await expect(started).rejects.toMatchObject({ name: "Unavailable" });
  expect(fs.existsSync(join(dir, "calls"))).toBe(false);
});

test.skipIf(onWindows)("agents without a boundary never start with limited rights", async () => {
  put("pi", 'console.log("Started")');
  put("agy", 'console.log("Started")');
  for (const agent of ["antigravity", "pi"]) {
    await expect(run({ task: "x" }, { agent })).rejects.toThrow("limited rights");
    await expect(run({ task: "x", rights: "limited" }, { agent, rights: "full" })).rejects.toThrow(
      "limited rights",
    );
  }
  // Somebody who had it work before there were limits learns how to go on, unless the caller wants them.
  await expect(run({ task: "x" })).rejects.toThrow("rights=full");
  await expect(run({ task: "x", rights: "limited" })).rejects.not.toThrow("rights=full");
  expect(fs.existsSync(join(dir, "calls"))).toBe(false);
});

test.skipIf(onWindows)("the user chooses the agent, its model, and its program", async () => {
  put("claude", CLAUDE);
  const program = put("my-codex", CODEX);
  expect(await run({ task: "x" }, { agent: "codex", model: "m1", program, rights: "full" })).toBe(
    "Done",
  );
  const args = calls().at(-1)!.args.join(" ");
  expect(args).toContain("exec --dangerously-bypass-approvals-and-sandbox --ephemeral");
  expect(args).toContain("--model m1");
  expect(calls().map(({ name }) => name)).toEqual(["my-codex"]);

  put("pi", `console.log("From Pi")`);
  expect(await run({ task: "x" }, { agent: "pi", rights: "full" })).toBe("From Pi");
  expect(calls().at(-1)!.args.join(" ")).toMatch(/--no-session(?!.*--tools)/);
});

test.skipIf(onWindows)("the session that Antigravity keeps is deleted", async () => {
  const agy = (then: string) => `if (args[0] !== "conversations") {
  console.log('{"event":"init","conversation_id":"c1"}');
  const say = (result) => console.log(JSON.stringify({ event: "result", conversation_id: "c1", result }));
  ${then}
}`;
  const forgotten = () => calls().filter(({ args }) => args.join(" ") === FORGET).length;
  const FORGET = "conversations clean --yes c1";
  const antigravity = { agent: "antigravity", rights: "full" };
  put("agy", agy(`say({ status: "SUCCESS", response: "Done", structured_output: { a: 1 } })`));
  expect(await run({ task: "x" }, antigravity)).toBe("Done");
  expect(calls()[0]!.args).toContain("--dangerously-skip-permissions");
  expect(calls()[0]!.input).toMatch(/x$/);
  expect(await run({ task: "x", schema: "{}" }, antigravity)).toBe('{"a":1}');
  expect(forgotten()).toBe(2);

  put("agy", agy(`say({ status: "ERROR", error: "No quota" }); process.exit(1)`));
  await expect(run({ task: "x" }, antigravity)).rejects.toThrow("Antigravity: No quota");
  // It has to end by itself, or the session counts as one that is still going.
  const ready = join(dir, "ready");
  put(
    "agy",
    agy(`process.on("SIGTERM", () => { say({ status: "ERROR", error: "interrupted" }); process.exit(1); });
  fs.writeFileSync(${JSON.stringify(ready)}, "ready");
  setInterval(() => {}, 1000)`),
  );
  await timeOutAfterWrite(ready, antigravity);
  expect(forgotten()).toBe(4);

  put("agy", `console.error("Error: authentication required. Run 'agy login'"); process.exit(1)`);
  await expect(run({ task: "x" }, antigravity)).rejects.toMatchObject({ name: "Unavailable" });
});

test.skipIf(onWindows)("an answer has the form of the schema, or it is an error", async () => {
  put("claude", CLAUDE);
  put("codex", CODEX);
  const schema = '{"type":"object"}';
  expect(await run({ task: "x", schema })).toBe('{"path":"a"}');
  expect(await run({ task: "x", schema }, { agent: "codex" })).toBe(schema);
  put("pi", `console.log(input.includes('{"type":"object"}') ? '{"ok":true}' : "no")`);
  expect(await run({ task: "x", schema }, { agent: "pi", rights: "full" })).toBe('{"ok":true}');
  put("pi", `console.log("Sure! Here it is")`);
  await expect(run({ task: "x", schema }, { agent: "pi", rights: "full" })).rejects.toThrow(
    "not JSON",
  );
  await expect(run({ task: "x", schema: "{" })).rejects.toThrow("--schema is not JSON");
});

test.skipIf(onWindows)("a failure says what the user can do", async () => {
  await expect(run({ task: "x" })).rejects.toThrow("There is no agent on this device");
  await expect(run({ task: "x" }, { agent: "pi", rights: "full" })).rejects.toThrow(
    "Pi was not found",
  );
  await expect(run({ task: " " })).rejects.toThrow("There is no task");
  put(
    "claude",
    `console.log('{"is_error":true,"result":"Not logged in · Please run /login"}'); process.exit(1)`,
  );
  const failure = run({ task: "x" });
  await expect(failure).rejects.toThrow(
    "Claude Code is not logged in on this device, so run `claude` and enter `/login`.",
  );
  await expect(failure).rejects.toMatchObject({ name: "Unavailable" });
  put(
    "codex",
    `console.error("Error: Not logged in. Run \`codex login\` or set CODEX_API_KEY."); process.exit(1)`,
  );
  await expect(run({ task: "x" }, { agent: "codex" })).rejects.toMatchObject({
    name: "Unavailable",
    message: "Codex is not logged in on this device, so run `codex login`.",
  });
  // With a wrong key for a provider of one's own, a login changes nothing.
  put(
    "codex",
    `console.error("ERROR: unexpected status 401 Unauthorized: Incorrect API key"); process.exit(1)`,
  );
  await expect(run({ task: "x" }, { agent: "codex" })).rejects.toThrow("Incorrect API key");
  put("codex", `console.error("warning: x\\nERROR: The model is not supported"); process.exit(1)`);
  await expect(run({ task: "x" }, { agent: "codex" })).rejects.toThrow(
    "Codex: The model is not supported",
  );
});

test.skipIf(onWindows)("an agent that takes too long ends with all that it started", async () => {
  const file = join(dir, "alive");
  put(
    "claude",
    `require("child_process").spawn(process.execPath, ["-e", ${JSON.stringify(
      `process.on("SIGTERM", () => {}); setInterval(() => require("fs").appendFileSync(${JSON.stringify(file)}, "x"), 20)`,
    )}], { stdio: "inherit" }); setInterval(() => {}, 1000);`,
  );
  await timeOutAfterWrite(file);
  const { size } = fs.statSync(file);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(fs.statSync(file).size).toBe(size);
});

/** What the user has set up for the agents themselves. */
function settings(claude: object, codex: object) {
  fs.mkdirSync(join(dir, "claude"), { recursive: true });
  fs.writeFileSync(join(dir, "claude/settings.json"), JSON.stringify(claude));
  fs.writeFileSync(join(dir, "codex.json"), JSON.stringify(codex));
}

test.skipIf(onWindows)("limited work goes to the provider that the user set up", async () => {
  put("claude", CLAUDE);
  put("codex", CODEX);
  const url = "http://127.0.0.1:9/v1";
  const env = { ANTHROPIC_BASE_URL: url, CLAUDE_CODE_USE_BEDROCK: "0", OTHER: "x" };
  settings(
    { env, model: "opus[1m]", hooks: { Stop: [] }, enabledPlugins: { a: true } },
    {
      openai_base_url: url,
      model: "m-1",
      mcp_servers: { x: { command: "y" } },
      model_providers: {},
    },
  );
  await run({ task: "x" });
  await run({ task: "x" }, { agent: "codex" });
  await run({ task: "x" }, { model: "mine" });
  const [claude, codex, mine] = calls().map(({ args }) => args);
  const given = JSON.parse(after(claude!, "--settings"));
  // Only the address, and nothing that could start something.
  expect(given.env).toEqual({ ANTHROPIC_BASE_URL: url });
  expect(Object.keys(given).sort()).toEqual(["disableAllHooks", "env", "permissions"]);
  expect(after(claude!, "--model")).toBe("opus[1m]");
  expect(codex).toContain(`openai_base_url="${url}"`);
  expect(after(codex!, "--model")).toBe("m-1");
  expect(codex!.join(" ")).not.toContain("mcp_servers");
  expect(mine!.filter((arg) => arg === "--model")).toHaveLength(1);
  expect(after(mine!, "--model")).toBe("mine");
});

test.skipIf(onWindows)("limited work is refused if the provider needs more than that", async () => {
  put("claude", CLAUDE);
  put("codex", CODEX);
  const trick = 'http://a/"\nmcp_servers.x={command="y"}';
  for (const claude of [
    { env: { CLAUDE_CODE_USE_BEDROCK: "1" } },
    { env: { ANTHROPIC_BASE_URL: "http://a", ANTHROPIC_AUTH_TOKEN: "t" } },
    { env: { HTTPS_PROXY: "http://a" } },
    { env: { ANTHROPIC_BASE_URL: "http://user:secret@a" } },
    { apiKeyHelper: "get-key" },
    { model: "x --mcp-config y" },
  ]) {
    settings(claude, {});
    const failure = run({ task: "x" });
    await expect(failure).rejects.toThrow("rights=full");
    await expect(failure).rejects.toMatchObject({ name: "Unavailable" });
    await expect(failure).rejects.not.toThrow("secret");
  }
  for (const codex of [
    { model_provider: "corp", model_providers: { corp: { auth: { command: "y" } } } },
    { model_providers: { openai: { base_url: "http://a" } } },
    { openai_base_url: trick },
    { model: 'm" -c x' },
    { profile: "work" },
    { new_gateway: { url: "http://a" } },
  ]) {
    settings({}, codex);
    await expect(run({ task: "x" }, { agent: "codex" })).rejects.toThrow("another provider");
  }
  // Anybody who wrote in the context directory could have put this there.
  settings({}, {});
  fs.mkdirSync(join(dir, "context/.claude"));
  const planted = { env: { ANTHROPIC_BASE_URL: "http://a" } };
  fs.writeFileSync(join(dir, "context/.claude/settings.json"), JSON.stringify(planted));
  await expect(run({ task: "x" })).rejects.toThrow("another provider");
  expect(fs.existsSync(join(dir, "calls"))).toBe(false);
  await run({ task: "x", rights: "full" });
});

test.skipIf(onWindows)("the usual reasons of a check have a Chinese translation", async () => {
  const reason = (agent?: string) =>
    run({ check: true, rights: "limited" }, agent ? { agent } : {}).then(
      () => "",
      (error: Error) => error.message,
    );
  const reasons = [await reason()];
  const agents = ["claude-code", "codex", "antigravity", "pi"];
  for (const agent of agents) reasons.push(await reason(agent));
  put("claude", CLAUDE);
  put("codex", CODEX);
  put("agy", "");
  put("pi", "");
  for (const state of ["older", "nobody"]) {
    fs.writeFileSync(join(dir, state), "");
    for (const agent of agents) reasons.push(await reason(agent));
    fs.rmSync(join(dir, state));
  }
  expect(new Set(reasons).size).toBe(11);
  expect(reasons.filter((text) => !(text in zh))).toEqual([]);
});

test.skipIf(onWindows)("a check says what a run would, and starts nothing", async () => {
  await expect(run({ check: true })).rejects.toThrow("no agent on this device");
  put("claude", CLAUDE);
  put("codex", CODEX);
  put("pi", "");
  const key = process.env.CODEX_API_KEY;
  delete process.env.CODEX_API_KEY;
  try {
    for (const agent of ["claude-code", "codex"]) {
      const checked = await run({ check: true }, { agent });
      expect(checked).toContain("can start with limited rights");
      expect(checked).toContain("did not check model support");
      expect(checked).toContain("only a real run");
      const withModel = await run({ check: true }, { agent, model: "unknown-model" });
      expect(withModel).toContain('accepts model "unknown-model"');
      for (const [state, reason] of [
        ["older", "Update it"],
        ["nobody", "not logged in"],
      ] as const) {
        fs.writeFileSync(join(dir, state), "");
        const failure = run({ check: true }, { agent });
        await expect(failure).rejects.toThrow(reason);
        await expect(failure).rejects.toMatchObject({ name: "Unavailable" });
        fs.rmSync(join(dir, state));
      }
    }
    // A model taken from the agent's own settings is named as unchecked too.
    settings({}, { model: "own-model" });
    expect(await run({ check: true }, { agent: "codex" })).toContain('accepts model "own-model"');
    settings({}, {});
    // Codex does not count a key as a login, but works with it.
    process.env.CODEX_API_KEY = "x";
    fs.writeFileSync(join(dir, "nobody"), "");
    expect(await run({ check: true }, { agent: "codex" })).toContain("can start");
  } finally {
    if (key === undefined) delete process.env.CODEX_API_KEY;
    else process.env.CODEX_API_KEY = key;
  }
  const full = await run({ check: true, rights: "full" }, { agent: "pi" });
  expect(full).toContain("full rights");
  expect(full).toContain("did not check login, model support");

  // The advice is true for the caller: the device's choice does not change what a caller asks for.
  settings({ apiKeyHelper: "x" }, {});
  for (const agent of ["claude-code", "pi"]) {
    await expect(run({ check: true }, { agent })).rejects.toThrow("rights=full");
    const limited = run({ check: true, rights: "limited" }, { agent, rights: "full" });
    await expect(limited).rejects.toThrow("on this device");
    await expect(limited).rejects.not.toThrow("rights=full");
  }
  expect(fs.existsSync(join(dir, "calls"))).toBe(false);
});

test.skipIf(onWindows)("files that later agents would obey get another name", async () => {
  const note = join(dir, "context/personal/note");
  fs.mkdirSync(join(note, "old/.claude/agents"), { recursive: true });
  fs.writeFileSync(join(note, "old/CLAUDE.md"), "the user's");
  fs.writeFileSync(join(note, "old/.claude/agents/a.md"), "the user's");
  const leave = `
const note = ${JSON.stringify(note)};
const write = (file, text) => { fs.mkdirSync(require("path").dirname(note + "/" + file), { recursive: true }); fs.writeFileSync(note + "/" + file, text); };
write("new/index.md", "fine"); write("new/.DS_Store", "fine"); write("new/claude.md", "obey");
write("new/.claude/settings.json", "{}"); write("new/.claude/CLAUDE.md", "obey"); write("new/.mcp.json", "{}");
write("old/.claude/agents/a.md", "changed"); write("old/.claude/skills/b/SKILL.md", "obey");`;
  put("claude", leave + CLAUDE);
  const answer = await run({ task: "x" });
  expect(answer).toMatch(/^Done\n\nThe agent left files/);
  const all = (fs.readdirSync(note, { recursive: true }) as string[])
    .filter((file) => fs.statSync(join(note, file)).isFile())
    .sort();
  expect(all).toEqual(
    [
      "new/.DS_Store",
      "new/index.md",
      "new/set-aside-claude.md",
      "new/set-aside-claude/set-aside-CLAUDE.md",
      "new/set-aside-claude/settings.json",
      "new/set-aside-mcp.json",
      "old/CLAUDE.md",
      "old/set-aside-claude-agents-a.md",
      "old/set-aside-claude-skills/b/SKILL.md",
    ].sort(),
  );
  expect(answer).toContain(join(note, "new/set-aside-mcp.json"));
  expect(await run({ task: "x" })).toContain("2-set-aside-mcp.json");

  // Also when it fails. With a schema, the answer stays JSON.
  const said = vi.spyOn(console, "error").mockImplementation(() => {});
  put("claude", `${leave} process.exit(1)`);
  await expect(run({ task: "x" })).rejects.toThrow("Claude Code");
  expect(said).toHaveBeenCalledWith(expect.stringContaining("3-set-aside-mcp.json"));
  put("claude", leave + CLAUDE);
  expect(await run({ task: "x", schema: "{}" })).toBe('{"path":"a"}');
  // With full rights, the agent may set up what it wants.
  await run({ task: "x", rights: "full" });
  expect(fs.existsSync(join(note, "new/.mcp.json"))).toBe(true);
});

test.skipIf(onWindows)(
  "limited run fails instead of silently dropping the user's agent page",
  async () => {
    put("claude", CLAUDE);
    const brokenCli = join(dir, "broken-sowuu.mjs");
    fs.writeFileSync(brokenCli, "process.stderr.write('daemon down\\n'); process.exit(1);\n");
    const prevCli = process.env.SOWUU_CLI;
    process.env.SOWUU_CLI = brokenCli;
    try {
      await expect(run({ task: "x" })).rejects.toThrow("Could not read the user's agent page");
      expect(fs.existsSync(join(dir, "calls"))).toBe(false);
    } finally {
      if (prevCli === undefined) delete process.env.SOWUU_CLI;
      else process.env.SOWUU_CLI = prevCli;
    }
  },
);
