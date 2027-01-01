import { execFile } from "node:child_process";
import * as fs from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

const SUPPLIES = "/sys/class/power_supply";

/** Whether this computer runs on its battery now. Windows is not asked and counts as no. */
export async function onBattery(): Promise<boolean> {
  try {
    if (process.platform === "darwin") {
      const { stdout } = await promisify(execFile)("/usr/bin/pmset", ["-g", "batt"]);
      return stdout.includes("'Battery Power'");
    }
    if (process.platform === "linux")
      // Others are those of a mouse or a headset.
      return fs
        .readdirSync(SUPPLIES)
        .filter((name) => name.startsWith("BAT"))
        .some((name) =>
          fs.readFileSync(join(SUPPLIES, name, "status"), "utf8").startsWith("Discharging"),
        );
  } catch {
    // A computer without a battery need not have any of this.
  }
  return false;
}
