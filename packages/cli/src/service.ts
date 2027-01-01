import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join, win32 } from "node:path";
import { isRunning, isTemporary, logFile, selfCommand, startDaemon, stopDaemon } from "./launch.ts";

/** Registers the background process with the system, for this user, so that it survives a restart. */
interface Service {
  file: string;
  content: string;
  enable: [string, string[]][];
  disable: [string, string[]][];
}

const LABEL = "com.skemind.sowuu.daemon";
/** Git for Windows brings programs with the same names, which can come first in `PATH`. */
const ofWindows = (program: string) =>
  win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", program);
const xml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export function describeService(home: string, platform = process.platform): Service {
  const [command, args] = selfCommand("daemon", "run");
  const env = {
    SOWUU_HOME: home,
    PATH: process.env.PATH ?? "",
    ...(process.env.LANG && { LANG: process.env.LANG }),
    ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
  };
  if (platform === "linux") {
    const quote = (text: string) =>
      `"${text.replace(/[\\"]/g, "\\$&").replaceAll("%", "%%").replaceAll("\n", "\\n").replaceAll("\r", "\\r")}"`;
    const base = process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config");
    return {
      file: join(base, "systemd/user/sowuu.service"),
      content: `[Unit]
Description=Sowuu personal context
After=network-online.target

[Service]
ExecStart=${[command, ...args].map((arg) => quote(arg).replaceAll("$", "$$$$")).join(" ")}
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
  if (platform === "darwin") {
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
  if (platform === "win32") {
    const identity = execFileSync(ofWindows("whoami.exe"), ["/user", "/fo", "csv", "/nh"], {
      encoding: "utf8",
    });
    const sid = identity.match(/S-1-[0-9-]+/)?.[0];
    if (!sid) throw new Error("Cannot identify the current Windows user");
    return windowsTask(home, sid);
  }
  throw new Error("Start `sowuu daemon run` from your system's service manager.");
}

export function windowsTask(home: string, sid: string): Service {
  // A task cannot set variables, so the app is started by the script that tells it to be Node.js.
  const [command, args] = process.versions.electron
    ? [join(dirname(process.execPath), "resources/bin/sowuu.cmd"), ["daemon", "run"]]
    : selfCommand("daemon", "run");
  const name = `${LABEL}-${sid}`;
  const file = join(home, "daemon-task.xml");
  const parameters = [...args, "--home", home].map((a) => `"${xml(a)}"`).join(" ");
  return {
    file,
    content: `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <Triggers><LogonTrigger><UserId>${sid}</UserId></LogonTrigger></Triggers>
  <Principals><Principal id="user">
    <UserId>${sid}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel>
  </Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <RestartOnFailure><Interval>PT1M</Interval><Count>999</Count></RestartOnFailure>
  </Settings>
  <Actions Context="user"><Exec>
    <Command>${xml(command)}</Command><Arguments>${parameters}</Arguments>
  </Exec></Actions>
</Task>
`,
    enable: [
      [ofWindows("schtasks.exe"), ["/Create", "/TN", name, "/XML", file, "/F"]],
      [ofWindows("schtasks.exe"), ["/Run", "/TN", name]],
    ],
    disable: [
      [ofWindows("schtasks.exe"), ["/End", "/TN", name]],
      [ofWindows("schtasks.exe"), ["/Delete", "/TN", name, "/F"]],
    ],
  };
}

/** Call this before anything changes. */
export function checkServiceProgram(script = process.argv[1] as string): void {
  if (process.versions.electron || !isTemporary(script)) return;
  throw new Error(
    "This copy of sowuu is in a cache that is emptied later, so it cannot start with the system. " +
      "Install it first with `npm install -g sowuu`, `pnpm add -g sowuu` or `bun add -g sowuu`.",
  );
}

export async function installService(home: string): Promise<string> {
  const service = describeService(home);
  removeService(service);
  fs.mkdirSync(dirname(service.file), { recursive: true });
  fs.mkdirSync(dirname(logFile(home)), { recursive: true });
  if (process.platform === "win32")
    fs.writeFileSync(service.file, "\ufeff" + service.content, "utf16le");
  else fs.writeFileSync(service.file, service.content);
  for (const [command, args] of service.enable) {
    try {
      execFileSync(command, args, { stdio: "pipe" });
    } catch (error) {
      if (args[0] === "/Create") fs.rmSync(service.file);
      throw error;
    }
  }
  const lines = [`Installed ${service.file}`];
  if (process.platform === "linux" && !lingers()) {
    lines.push("To keep it running while you are logged out: loginctl enable-linger");
  }
  for (let i = 0; i < 150; i++) {
    if (await isRunning(home)) return lines.join("\n");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Installed ${service.file} but the daemon did not answer within 15 seconds`);
}

/** Makes the background process run the installed program, through the system when it starts Sowuu. */
export async function restartDaemon(home: string): Promise<boolean> {
  if (!hasService(home)) {
    await stopDaemon(home);
    await startDaemon(home);
    return false;
  }
  checkServiceProgram();
  await stopDaemon(home);
  // Written again, because Node.js or the AppImage, whose path has the version, may have moved.
  await installService(home);
  return true;
}

/** Whether Sowuu starts with the system, for this home and not for another one of the same user. */
export function hasService(home: string): boolean {
  // Elsewhere the user's own service manager starts it, and Sowuu does not know about that.
  if (!["linux", "darwin", "win32"].includes(process.platform)) return false;
  const { file, content } = describeService(home);
  if (!fs.existsSync(file)) return false;
  // The file of Windows is inside the home.
  if (process.platform === "win32") return true;
  const line = content.split("\n").find((text) => text.includes("SOWUU_HOME")) as string;
  return fs.readFileSync(file, "utf8").includes(line);
}

export function uninstallService(home: string): string {
  return removeService(describeService(home));
}

function removeService({ file, disable }: Service): string {
  if (!fs.existsSync(file)) return "No service is installed";
  for (const [command, args] of disable) {
    try {
      execFileSync(command, args, { stdio: "pipe" });
    } catch (error) {
      if (command === "systemctl" || args[0] === "/Delete") throw error;
    }
  }
  fs.rmSync(file);
  if (process.platform === "linux") execFileSync("systemctl", ["--user", "daemon-reload"]);
  return `Removed ${file}`;
}

function lingers(): boolean {
  return fs.existsSync(join("/var/lib/systemd/linger", userInfo().username));
}
