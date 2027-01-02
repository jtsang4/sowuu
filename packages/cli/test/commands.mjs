// Runs commands one after the other in one process, for a test that needs hundreds of them. Loading Node.js and the
// program for each takes longer than what most of them do. Each gets a fresh copy of the program, its own arguments,
// input, environment and directory, and ends when it would end the process.
//
// Started with the path of the program. Each line of the input is { cwd, args, input }, each line of the output
// the answer { code, out, err }.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";

const program = process.argv[2];
const env = { ...process.env };
const requests = createInterface({ input: process.stdin });
const writeSync = fs.writeSync;
const answer = process.stdout.write.bind(process.stdout);
const exit = process.exit.bind(process);
const ENDED = new Error("The command has ended");

// Each command adds its listeners, and expects that they go with it.
for (const emitter of [process, process.stdout, process.stderr]) emitter.setMaxListeners(0);

let current;
const say = (to, data) => {
  if (current) current[to] += Buffer.from(data).toString();
};
const end = (code) => {
  current?.done(Number(code ?? 0));
  current = undefined;
};

fs.writeSync = (fd, data, ...rest) => {
  if (fd !== 1) return writeSync(fd, data, ...rest);
  say("out", data);
  return Buffer.byteLength(data);
};
syncBuiltinESMExports();
for (const [stream, to] of [
  [process.stdout, "out"],
  [process.stderr, "err"],
]) {
  stream.write = (data, encoding, done) => {
    say(to, data);
    const call = typeof encoding === "function" ? encoding : done;
    if (call) process.nextTick(call);
    return true;
  };
}
// Nothing after it may run, as if the process were gone.
process.exit = (code) => {
  end(code ?? process.exitCode);
  throw ENDED;
};
const fail = (error) => {
  if (error === ENDED) return;
  say("err", `${error?.stack ?? error}\n`);
  end(1);
};
process.on("unhandledRejection", fail).on("uncaughtException", fail);

let count = 0;
for await (const line of requests) {
  const { cwd, args, input } = JSON.parse(line);
  for (const name of Object.keys(process.env)) if (!(name in env)) delete process.env[name];
  Object.assign(process.env, env);
  process.chdir(cwd);
  process.argv = [process.argv[0], program, ...args];
  process.exitCode = undefined;
  Object.defineProperty(process, "stdin", {
    configurable: true,
    value: Readable.from([Buffer.from(input)]),
  });
  const said = { out: "", err: "" };
  const code = await new Promise((done) => {
    current = Object.assign(said, { done });
    import(`${pathToFileURL(program).href}?${count++}`).catch(fail);
  });
  answer(`${JSON.stringify({ code, out: said.out, err: said.err })}\n`);
}
exit(0);
