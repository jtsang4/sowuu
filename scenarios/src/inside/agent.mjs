import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { text } from "node:stream/consumers";
import { ask } from "./hub.mjs";

const [, , kind, ...args] = process.argv;
let output;
if (kind === "claude") {
  const at = args.indexOf("--settings");
  const file = args[at + 1];
  if (at >= 0 && file && !file.trimStart().startsWith("{")) {
    try {
      args[at + 1] = readFileSync(file, "utf8");
    } catch {
      args[at + 1] = resolve(file);
    }
  }
}
if (kind === "codex") {
  const take = (flag) => {
    const at = args.indexOf(flag);
    if (at >= 0 && args[at + 1]) return args.splice(at, 2)[1];
  };
  output = take("--output-last-message");
  const schema = take("--output-schema");
  if (schema) args.push("--json-schema", readFileSync(schema, "utf8"));
}
const answer = await ask("/agent", {
  kind,
  args,
  cwd: process.cwd(),
  ppid: process.ppid,
  input: process.stdin.isTTY || args[0] === "app-server" ? "" : await text(process.stdin),
});
if (answer.error) console.error(answer.error);
if (answer.log) process.stderr.write(answer.log);
if (output && answer.code === 0) writeFileSync(output, answer.answer);
if (answer.out) process.stdout.write(answer.out);
process.exitCode = answer.code ?? 1;
