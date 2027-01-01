import { cronDue, startJob } from "./schedule.ts";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { text } from "node:stream/consumers";

const args = process.argv.slice(2);
const store = join(process.env.HOME, "Library/Application Support/crontab");
const user = process.env.USER || "user";
const field = /^(\*|\d+(-\d+)?)(\/\d+)?(,(\*|\d+(-\d+)?)(\/\d+)?)*$/;

const valid = (content) => {
  for (const raw of content.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (/^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(line)) continue;
    if (/^@(hourly|daily|midnight|weekly|monthly|reboot)\s+\S/.test(line)) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 6 || !parts.slice(0, 5).every((p) => field.test(p))) return raw;
  }
  return null;
};

if (args[0] === "--wake") {
  const [, from, to] = args.map(Number);
  const extraEnv = {};
  for (const raw of readFileSync(store, "utf8").split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const assign = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (assign) {
      extraEnv[assign[1]] = assign[2].replace(/^["']|["']$/g, "");
      continue;
    }
    const macro = /^@(hourly|daily|midnight|weekly|monthly)\s+(.+)$/.exec(line);
    let expr;
    let command;
    if (macro) {
      expr = {
        hourly: "0 * * * *",
        daily: "0 0 * * *",
        midnight: "0 0 * * *",
        weekly: "0 0 * * 0",
        monthly: "0 0 1 * *",
      }[macro[1]];
      command = macro[2];
    } else {
      const match = /^(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.+)$/.exec(line);
      if (!match) continue;
      expr = match[1];
      command = match[2];
    }
    if (cronDue(expr, from, to)) {
      startJob({ ProgramArguments: ["/bin/sh", "-c", command], EnvironmentVariables: extraEnv });
    }
  }
} else if (args.includes("-l")) {
  if (!existsSync(store)) {
    console.error(`crontab: no crontab for ${user}`);
    process.exit(1);
  }
  process.stdout.write(readFileSync(store, "utf8"));
} else if (args.includes("-r")) {
  rmSync(store, { force: true });
} else {
  const file = args.find((arg) => arg !== "-u" && !arg.startsWith("-")) ?? "-";
  const content = file === "-" ? await text(process.stdin) : readFileSync(file, "utf8");
  const bad = valid(content);
  if (bad !== null) {
    console.error(`crontab: errors in crontab file, can't install: ${bad}`);
    process.exit(1);
  }
  mkdirSync(dirname(store), { recursive: true });
  writeFileSync(store, content.endsWith("\n") || !content ? content : `${content}\n`);
}
