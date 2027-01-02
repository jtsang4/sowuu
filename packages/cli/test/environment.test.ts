import { execFile, spawn } from "node:child_process";
import * as fs from "node:fs";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { createConfig } from "@sowuu/core";
import { createClient } from "@sowuu/core/ipc";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { stopDaemon } from "../src/launch.ts";
import { removeDir } from "../../core/test/remove-dir.ts";

const CLI = join(import.meta.dirname, "../dist/main.mjs");
const run = promisify(execFile);
const unix = test.skipIf(process.platform === "win32");

function device() {
  const dir = fs.mkdtempSync(join(tmpdir(), "sowuu-login-"));
  const home = join(dir, "data");
  createConfig(home, { root: join(dir, "context"), name: "Desk" });
  const shell = join(dir, "shell");
  const env: NodeJS.ProcessEnv = {
    HOME: dir,
    SOWUU_HOME: home,
    CLAUDE_CONFIG_DIR: join(dir, "claude"),
    CODEX_HOME: join(dir, "codex"),
    LOGNAME: "reader",
    LANG: "C",
    PATH: "/usr/bin:/bin",
    SHELL: shell,
    ACCOUNT: "inherited",
  };
  const profile = (lines: string) =>
    fs.writeFileSync(
      shell,
      `#!/bin/sh
[ "$1" = -ilc ] || exit 1
${lines}
eval "$2"
`,
      { mode: 0o755 },
    );
  const cli = async (...args: string[]) =>
    (await run(process.execPath, [CLI, ...args], { env })).stdout.trim();
  const client = createClient(home);
  const service = async () => {
    const child = spawn(process.execPath, [CLI, "daemon", "run"], { env });
    let log = "";
    child.stdout.on("data", (chunk) => (log += String(chunk)));
    child.stderr.on("data", (chunk) => (log += String(chunk)));
    await vi.waitFor(async () => expect((await client.status()).pid).toBe(child.pid), {
      timeout: 15_000,
    });
    return () => log;
  };
  onTestFinished(async () => {
    await stopDaemon(home);
    removeDir(dir);
  });
  const check = () =>
    cli("run", join(dir, "context/skills/agent-providers/scripts/run.ts"), "--check");
  return { dir, home, env, profile, cli, service, check };
}

// A source checks its login by running a program that only the user's profile can find.
function source(dir: string) {
  const extension = join(dir, "letters");
  fs.mkdirSync(extension);
  fs.writeFileSync(
    join(extension, "package.json"),
    JSON.stringify({
      name: "letters",
      version: "1.0.0",
      sowuu: { title: "Letters", api: 1, owns: ["letters"], collector: "collector.ts" },
    }),
  );
  fs.writeFileSync(
    join(extension, "collector.ts"),
    `
    import { execFileSync } from "node:child_process";
    export default () => {
      const result = execFileSync(process.execPath, [
        ${JSON.stringify(CLI)}, "run", ${JSON.stringify(join(dir, "context/skills/agent-providers/scripts/run.ts"))}, "--check"
      ], { encoding: "utf8" });
      if (!result.includes("Claude Code can start with limited rights")) throw new Error("Cannot start");
    };`,
  );
  fs.mkdirSync(join(dir, "my bin"));
  fs.writeFileSync(
    join(dir, "my bin/claude"),
    `#!/bin/sh
if [ "$1" = --help ]; then
  echo "--restricted --strict-mcp-config --tools --permission-mode --permission-prompts --settings --allowedTools --safe-mode --disallowedTools"
elif [ "$1 $2" = "auth status" ] &&
  [ "$SOWUU_HOME" = "$HOME/data" ] && [ "$SOWUU_DEV" != 1 ] &&
  [ "$USER" = reader ] && [ "$LOGNAME" = reader ] && [ "$LANG" = C ] &&
  [ "$ACCOUNT" = "from the profile" ] && [ "$LETTER_KEY" = "example=one
two" ]; then
  echo '{"loggedIn": true}'
else
  echo '{"loggedIn": false}'
  exit 1
fi`,
    { mode: 0o755 },
  );
  return extension;
}

const loggedIn = `
echo "greeting"
echo "a private diagnostic" >&2
export PATH="$HOME/my bin:$PATH" ACCOUNT="from the profile" SOWUU_HOME=/other SOWUU_DEV=1
export LETTER_KEY="example=one
two"`;

unix("the service gets the current profile even with an old PATH and a terminal type", async () => {
  const { dir, env, profile, cli, service } = device();
  env.TERM = "dumb";
  profile(loggedIn);
  const log = await service();
  expect(await cli("ext", "add", "--yes", source(dir))).toContain("Installed letters");
  expect(log() + (await cli("--json", "status"))).not.toMatch(/greeting|diagnostic|example=one/);
});

unix("a command outside a terminal reads the profile again at every start", async () => {
  const { dir, home, profile, cli } = device();
  profile("echo 'private diagnostic' >&2; exit 1");
  await cli("daemon", "start");
  expect(await cli("status")).toContain("login shell");
  await cli("daemon", "stop");
  profile(loggedIn);
  await cli("daemon", "start");
  expect(await cli("status")).not.toContain("login shell");
  expect(await cli("ext", "add", "--yes", source(dir))).toContain("Installed letters");
  expect(fs.readFileSync(join(home, "logs/daemon.log"), "utf8")).not.toMatch(
    /diagnostic|example=one/,
  );
});

unix("a terminal keeps the programs and login chosen for that command", async () => {
  const { dir, env, profile, cli, check } = device();
  env.USER = "reader";
  env.TERM = "xterm";
  env.PATH = join(dir, "my bin") + ":" + env.PATH;
  env.ACCOUNT = "from the profile";
  env.LETTER_KEY = "example=one\ntwo";
  profile("export ACCOUNT=other");
  await cli("daemon", "start");
  expect(await cli("ext", "add", "--yes", source(dir))).toContain("Installed letters");
  expect(await check()).toContain("Claude Code can start with limited rights");
});

unix("a profile may use Sowuu, leave a program running and set PATH anew", async () => {
  const { dir, env, profile, cli, service } = device();
  fs.mkdirSync(join(dir, "own"));
  fs.writeFileSync(
    join(dir, "own/sowuu"),
    `#!/bin/sh\nexec "${process.execPath}" "${CLI}" "$@"\n`,
    { mode: 0o755 },
  );
  env.PATH = `${join(dir, "own")}:${env.PATH}`;
  onTestFinished(() => void process.kill(Number(fs.readFileSync(join(dir, "helper"), "utf8"))));
  profile(`sowuu status > "$HOME/answer" 2>&1
sleep 60 &
echo $! > "$HOME/helper"
${loggedIn.replace("$PATH", "/usr/bin:/bin")}`);
  const started = Date.now();
  await service();
  expect(Date.now() - started).toBeLessThan(9000);
  expect(fs.readFileSync(join(dir, "answer"), "utf8")).toContain("still reading this profile");
  expect(await cli("status")).not.toContain("login shell");
  // Its program is found in the PATH of the profile, and the command in that of the service.
  const extension = source(dir);
  const collector = join(extension, "collector.ts");
  fs.writeFileSync(
    collector,
    fs
      .readFileSync(collector, "utf8")
      .replace("execFileSync(process.execPath, [", 'execFileSync("sowuu", [')
      .replace(`${JSON.stringify(CLI)}, `, ""),
  );
  expect(await cli("ext", "add", "--yes", extension)).toContain("Installed letters");
});

unix("an account without a login shell lacks nothing", async () => {
  const { env, service, cli } = device();
  env.SHELL = "/usr/sbin/nologin";
  await service();
  expect(await cli("status")).not.toContain("login shell");
});

unix("the exchange with a private server uses the certificates from the profile", async () => {
  const { dir, env, service, profile, cli } = device();
  const [key, cert] = [join(dir, "key.pem"), join(dir, "cert.pem")];
  const subject = ["-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost"];
  await run("openssl", [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-days",
    "2",
    "-keyout",
    key,
    "-out",
    cert,
    ...subject,
  ]);
  let requests = 0;
  const server = createServer(
    { key: fs.readFileSync(key), cert: fs.readFileSync(cert) },
    (_, response) => {
      requests++;
      response.writeHead(404).end();
    },
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => void server.close());
  profile(`export NODE_EXTRA_CA_CERTS="${cert}"`);
  await service();
  env.TERM = "xterm";
  const { port } = server.address() as AddressInfo;
  await expect(
    cli("connect", `https://localhost:${port}`, "--token", "invented"),
  ).rejects.toThrow();
  expect(requests).toBeGreaterThan(0);
});

unix("the service starts even without a shell and gives a local explanation", async () => {
  const { service, cli } = device();
  await service();
  expect(await cli("status")).toContain("login shell");
});

unix("a prompt gets EOF and a stuck profile cannot hold up the service", async () => {
  const { dir, env, service, profile, cli } = device();
  profile(`read -r answer || touch "$HOME/no-input"
trap '' TERM
sleep 60 &
echo $! > "$HOME/helper"
wait`);
  const ready = service();
  await vi.waitFor(() => expect(fs.existsSync(join(dir, "no-input"))).toBe(true), {
    timeout: 5000,
  });
  // A command that arrives meanwhile must wait for the service, not start a competing daemon.
  env.TERM = "xterm";
  const [status] = await Promise.all([cli("status"), ready]);
  expect(status).toContain("login shell");
  expect(fs.existsSync(join(dir, "data/logs/daemon.log"))).toBe(false);
  const pid = Number(fs.readFileSync(join(dir, "helper"), "utf8"));
  await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow());
});

test("a collector and its children find this copy despite a missing or different command", async () => {
  const { dir, env, cli } = device();
  env.TERM = "dumb";
  env.PATH = dir;
  env.SOWUU_CLI = join(dir, "old");
  const extension = source(dir);
  fs.writeFileSync(
    join(extension, "collector.ts"),
    `
    import { execFileSync, execSync } from "node:child_process";
    import { linkKey, sowuuCommand, windowsShell } from "@sowuu/sdk";
    export default () => {
      if (linkKey("http://www.insurer.example/a%2Fb/?utm_source=mail&q=1") !== "insurer.example/a%2Fb?q=1") throw new Error("Different versions");
      if (!windowsShell("tool.cmd", ["a&b"]).env.SOWUU_PART_1) throw new Error("Missing windowsShell");
      const [node, [file]] = sowuuCommand([]);
      if (node !== process.execPath || file !== ${JSON.stringify(fs.realpathSync(CLI))}) throw new Error("Wrong copy");
      const version = execFileSync(...sowuuCommand(["--version"]), { encoding: "utf8" });
      const found = execSync("sowuu --version", { encoding: "utf8" });
      if (version.trim() !== found.trim()) throw new Error("Different versions");
    };`,
  );
  expect(await cli("ext", "add", "--yes", extension)).toContain("Installed letters");
  await cli("daemon", "stop");
  fs.writeFileSync(join(dir, "sowuu"), "#!/bin/sh\necho old\n", { mode: 0o755 });
  fs.writeFileSync(join(dir, "sowuu.cmd"), "@echo old\r\n");
  await cli("daemon", "start");
  expect(await cli("ext", "ls")).not.toContain("Different versions");
});
