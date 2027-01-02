// The command of an online service.
import { ask } from "./hub.mjs";

const [service, ...args] = process.argv.slice(2);
try {
  const { ok, text } = await ask("/service", { service, args, ppid: process.ppid });
  (ok ? process.stdout : process.stderr).write(`${text}\n`);
  process.exitCode = ok ? 0 : 1;
} catch (error) {
  console.error(`${service}: ${error.message}`);
  process.exitCode = 1;
}
