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
