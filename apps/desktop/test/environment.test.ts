import * as fs from "node:fs";
import { join } from "node:path";
import { createConfig } from "@sowuu/core/config";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { Demo } from "./demo.ts";

test.skipIf(process.platform === "win32")(
  "the app shows a failed login shell and reads the profile again when it restarts the daemon",
  async () => {
    const demo = new Demo();
    const shell = join(demo.dir, "shell");
    const home = demo.home("Desk");
    createConfig(home, { root: demo.root("Desk"), name: "Desk" });
    vi.stubEnv("SHELL", shell);
    vi.stubEnv("TERM", undefined);
    onTestFinished(async () => {
      vi.unstubAllEnvs();
      await demo.close();
    });
    fs.writeFileSync(shell, "#!/bin/sh\necho private-diagnostic >&2\nexit 1\n", { mode: 0o755 });
    const { page } = await demo.open("Desk");
    await page.getByText(/login shell.*sowuu daemon restart/).waitFor();
    expect(await demo.cli("Desk", "status")).not.toContain("private-diagnostic");
    fs.writeFileSync(shell, '#!/bin/sh\ntouch "$SOWUU_HOME/read-profile"\neval "$2"\n');
    await demo.cli("Desk", "daemon", "stop");
    await vi.waitFor(() => expect(fs.existsSync(join(home, "read-profile"))).toBe(true), {
      timeout: 15_000,
    });
    await page.getByRole("button", { name: /Only on this device/ }).waitFor();
    expect(await page.getByText(/login shell/).count()).toBe(0);
  },
);

test.skipIf(process.platform === "win32")(
  "a missing login appears on the overview and clears after the next successful check",
  async () => {
    const demo = new Demo();
    const program = join(demo.dir, "claude");
    const root = demo.root("Desk");
    const cli = (...args: string[]) => demo.cli("Desk", ...args);
    const check = () => cli("run", join(root, "skills/agent-providers/scripts/run.ts"), "--check");
    onTestFinished(() => demo.close());
    await cli("init", "--root", root, "--name", "Desk");
    await cli("ext", "set", "agent-providers", "agent=claude-code", `program=${program}`);
    fs.writeFileSync(
      program,
      `#!/bin/sh
if [ "$1" = --help ]; then
  echo "--restricted --strict-mcp-config --tools --permission-mode --permission-prompts --settings --allowedTools --safe-mode --disallowedTools"
elif [ "$1 $2" = "auth status" ]; then
  echo '{"loggedIn":false, "token":"private-diagnostic"}'
  exit 1
fi`,
      { mode: 0o755 },
    );
    const { page } = await demo.open("Desk", { language: "zh-CN" });
    await expect(check()).rejects.toThrow("Claude Code is not logged in");
    const login = page.getByText(/Claude Code.*登录.*`claude`.*`\/login`/);
    await login.waitFor();
    expect(await cli("status")).toContain(
      "Claude Code is not logged in on this device, so run `claude` and enter `/login`.",
    );
    expect(await cli("--json", "status")).not.toContain("private-diagnostic");
    fs.writeFileSync(
      program,
      fs.readFileSync(program, "utf8").replace("false", "true").replace("exit 1", "exit 0"),
    );
    expect(await check()).toBe("Claude Code can start with limited rights");
    await login.waitFor({ state: "detached" });
    expect(await cli("status")).not.toContain("not logged in");
  },
);
