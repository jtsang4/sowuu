// What `claude` and `codex` are for an invented person: asks the program outside how to start the real one, passes
// everything on, and reports what it said. It has no settings of its own, so nothing here tells an agent anything.
import { spawn, spawnSync } from "node:child_process";
import { ask } from "./hub.mjs";

const [kind, ...args] = process.argv.slice(2);
const plan = await ask("/begin", {
  kind,
  args,
  cwd: process.cwd(),
  pid: process.pid,
  ppid: process.ppid,
});
if (plan.error) {
  console.error(plan.error);
  process.exit(1);
}
// Whatever an agent starts is inside already, and a second sandbox cannot be set up in there.
const isInside =
  spawnSync("/usr/bin/sandbox-exec", ["-f", plan.sandbox, "/usr/bin/true"]).status !== 0;
const command = isInside ? plan.command : "/usr/bin/sandbox-exec";
const all = isInside ? plan.args : ["-f", plan.sandbox, plan.command, ...plan.args];
const child = spawn(command, all, {
  env: { ...process.env, ...plan.env },
  stdio: [process.stdin.isTTY ? "ignore" : "pipe", "pipe", "pipe"],
});
const said = { input: "", out: "", log: "" };
let rest = "";
let code = 1;
let isLate = false;
process.stdin.on("data", (data) => {
  said.input += data;
  child.stdin?.write(data);
});
process.stdin.on("end", () => child.stdin?.end());
child.stdin?.on("error", () => {});
child.stdout.setEncoding("utf8").on("data", (data) => {
  said.out += data;
  if (!plan.reply) return process.stdout.write(data);
  rest += data;
  const lines = rest.split("\n");
  rest = lines.pop();
  for (const line of lines) reply(line);
});
child.stderr.setEncoding("utf8").on("data", (data) => {
  said.log += data;
  process.stderr.write(data);
});

/** The caller asked for the answer only, and gets it in the form that it asked for. */
function reply(line) {
  let event;
  try {
    event = JSON.parse(line);
  } catch {
    return;
  }
  if (event.type !== "result") return;
  process.stdout.write(`${plan.reply === "json" ? line : (event.result ?? "")}\n`);
}

const stop = () => {
  child.kill("SIGTERM");
  setTimeout(() => child.kill("SIGKILL"), 4000).unref();
};
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(signal, stop);
const timer = setTimeout(() => {
  isLate = true;
  stop();
}, plan.milliseconds);
child.once("error", (error) => (said.log += error.message));
await new Promise((resolve) =>
  child
    .once("close", (status) => {
      code = status ?? 1;
      resolve();
    })
    .once("error", resolve),
);
clearTimeout(timer);
await ask("/end", { id: plan.id, code, isLate, ...said });
// The exit waits for the output, because a pipe cuts off the rest.
process.stdout.write("", () => process.exit(code));
