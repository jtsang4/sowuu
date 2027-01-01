// The file tools of an agent working with limited rights. Every call has a separate OS sandbox.
import * as fs from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

const [method, writable, encoded] = process.argv.slice(2);
const { path = ".", pattern, text, before } = JSON.parse(Buffer.from(encoded, "base64"));
const file = resolve(path);
const inside = (root) => file === root || file.startsWith(root + sep);
if (!inside(process.cwd())) throw new Error("Outside the working directory");
if (method === "read") {
  process.stdout.write(fs.readFileSync(file));
} else if (method === "glob" || method === "grep") {
  if (method === "glob" && (pattern.includes("..") || pattern.startsWith("/")))
    throw new Error("Use a relative pattern");
  const regex = method === "grep" && new RegExp(pattern, "iu");
  for (const name of fs.globSync(regex ? "**/*" : pattern, { cwd: file })) {
    const target = join(file, name);
    if (!fs.lstatSync(target).isFile()) continue;
    const short = relative(process.cwd(), target);
    if (!regex) console.log(short);
    else if (fs.statSync(target).size < 4000000) {
      const lines = fs.readFileSync(target, "utf8").split("\n");
      lines.forEach((line, n) => {
        if (regex.test(line)) console.log(`${short}:${n + 1}:${line}`);
      });
    }
  }
} else {
  const protectedName = /^(?:\.|(?:CLAUDE(?:\.local)?|AGENTS(?:\.override)?|GEMINI)\.md$)/i;
  if (
    !inside(resolve(writable)) ||
    relative(process.cwd(), file)
      .split(sep)
      .some((name) => protectedName.test(name))
  )
    throw new Error("Outside the allowed content");
  if (method === "edit") {
    const original = fs.readFileSync(file, "utf8");
    if (!before || original.split(before).length !== 2)
      throw new Error("Match the old text exactly once");
    fs.writeFileSync(
      file,
      original.replace(before, () => text),
    );
  } else if (method === "write") {
    fs.mkdirSync(dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
}
