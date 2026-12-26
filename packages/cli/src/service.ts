import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { logFile, selfCommand } from "./launch.ts";

/** Registers the background process with the system, for this user, so that it survives a restart. */
interface Service {
  file: string;
  content: string;
  enable: [string, string[]][];
  disable: [string, string[]][];
}

const LABEL = "dev.sowuu.daemon";

function describeService(home: string): Service {
  const [command, args] = selfCommand("daemon", "run");
  const env = { SOWUU_HOME: home, PATH: process.env.PATH ?? "" };
  if (process.platform === "linux") {
    const quote = (text: string) =>
      `"${text.replace(/[\\"]/g, "\\$&").replaceAll("%", "%%").replaceAll("$", "$$$$")}"`;
    const base = process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config");
    return {
      file: join(base, "systemd/user/sowuu.service"),
      content: `[Unit]
Description=Sowuu personal context
After=network-online.target

[Service]
ExecStart=${[command, ...args].map(quote).join(" ")}
${Object.entries(env)
  .map(([key, value]) => `Environment=${quote(`${key}=${value}`)}`)
  .join("\n")}
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
`,
      enable: [
        ["systemctl", ["--user", "daemon-reload"]],
        ["systemctl", ["--user", "enable", "--now", "sowuu.service"]],
      ],
      disable: [["systemctl", ["--user", "disable", "--now", "sowuu.service"]]],
    };
  }
  if (process.platform === "darwin") {
    const xml = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
    const strings = [command, ...args].map((a) => `    <string>${xml(a)}</string>`).join("\n");
    const file = join(homedir(), "Library/LaunchAgents", `${LABEL}.plist`);
    const domain = `gui/${process.getuid?.() ?? 0}`;
    return {
      file,
      content: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array>
${strings}
  </array>
  <key>EnvironmentVariables</key><dict>
${Object.entries(env)
  .map(([key, value]) => `    <key>${key}</key><string>${xml(value)}</string>`)
  .join("\n")}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>StandardOutPath</key><string>${xml(logFile(home))}</string>
  <key>StandardErrorPath</key><string>${xml(logFile(home))}</string>
</dict></plist>
`,
      enable: [["launchctl", ["bootstrap", domain, file]]],
      disable: [["launchctl", ["bootout", `${domain}/${LABEL}`]]],
    };
  }
  throw new Error("Start `sowuu daemon run` from the Task Scheduler on this system.");
}

export function installService(home: string): string {
  const service = describeService(home);
  if (fs.existsSync(service.file)) uninstallService(home);
  fs.mkdirSync(dirname(service.file), { recursive: true });
  fs.mkdirSync(dirname(logFile(home)), { recursive: true });
  fs.writeFileSync(service.file, service.content);
  for (const [command, args] of service.enable) execFileSync(command, args, { stdio: "pipe" });
  const lines = [`Installed ${service.file}`];
  if (process.platform === "linux" && !lingers()) {
    lines.push("To keep it running while you are logged out: loginctl enable-linger");
  }
  return lines.join("\n");
}

export function uninstallService(home: string): string {
  const { file, disable } = describeService(home);
  if (!fs.existsSync(file)) return "No service is installed";
  for (const [command, args] of disable) {
    try {
      execFileSync(command, args, { stdio: "pipe" });
    } catch {
      // It was not loaded.
    }
  }
  fs.rmSync(file);
  return `Removed ${file}`;
}

function lingers(): boolean {
  return fs.existsSync(join("/var/lib/systemd/linger", userInfo().username));
}
