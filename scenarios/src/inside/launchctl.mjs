// `launchctl` for an invented person. The real one would change the system of whoever runs the story. It starts the
// background process of Sowuu as the system would, and refuses everything else.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const [command, domain = "", file] = process.argv.slice(2);
const state = fileURLToPath(new URL("launched", import.meta.url));
const fail = (text) => {
  console.error(text);
  process.exit(5);
};
if (command === "bootstrap" && file) {
  const read = ["-convert", "json", "-o", "-", file];
  const job = JSON.parse(execFileSync("/usr/bin/plutil", read, { encoding: "utf8" }));
  const [program, ...args] = job.ProgramArguments ?? [];
  if (!/sowuu/i.test(job.Label ?? "") || !args.includes("daemon")) {
    fail("Bootstrap failed: 5: Input/output error");
  }
  const env = { ...process.env, ...job.EnvironmentVariables };
  const child = spawn(program, args, { env, detached: true, stdio: "ignore" });
  writeFileSync(state, String(child.pid));
  child.unref();
} else if (command === "bootout" && /sowuu/i.test(domain)) {
  if (!existsSync(state)) fail("Boot-out failed: 3: No such process");
  try {
    process.kill(Number(readFileSync(state, "utf8")), "SIGTERM");
  } catch {
    // It has ended already.
  }
  rmSync(state);
} else if (command === "list" || command === "print") {
  if (!existsSync(state)) fail("Could not find service");
  console.log(`${readFileSync(state, "utf8")}\t0\tcom.skemind.sowuu.daemon`);
} else fail("Operation not permitted");
