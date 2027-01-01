import { text } from "node:stream/consumers";
import { ask } from "./hub.mjs";

const [, , kind, ...args] = process.argv;
const answer = await ask("/agent", {
  kind,
  args,
  cwd: process.cwd(),
  ppid: process.ppid,
  input: process.stdin.isTTY ? "" : await text(process.stdin),
});
if (answer.error) console.error(answer.error);
if (answer.log) process.stderr.write(answer.log);
if (answer.out) process.stdout.write(answer.out);
process.exitCode = answer.code ?? 1;
