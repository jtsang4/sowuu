import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { zstdDecompress } from "node:zlib";
import { defineScript } from "@sowuu/sdk/script";

const decompress = promisify(zstdDecompress);
const PLACE = "original/";
const nameOf = (path: string) => path.slice(PLACE.length).replace(/\.zst$/, "");

export default defineScript({
  description: "Prints an original file of a session, or lists them if there are several.",
  input: {
    session: { type: "string", required: true, description: "Address of the session" },
    file: { type: "string", description: "Name of the file, as the list shows it" },
    out: { type: "string", description: "Writes to this file instead of printing it" },
  },
  async run({ input, resources }) {
    const session = await resources.read(input.session as string);
    if (session?.type.split("/")[0] !== "agent-session") {
      throw new Error(`No session at ${input.session as string}`);
    }
    const originals = session.files.filter(({ path }) => path.startsWith(PLACE));
    if (originals.length === 0) throw new Error("No original was kept of this session");
    const chosen =
      input.file === undefined && originals.length === 1
        ? originals[0]
        : originals.find(({ path }) => nameOf(path) === input.file);
    if (!chosen) {
      const list = originals.map(({ path, size }) => `${nameOf(path)}  ${size} bytes compressed`);
      if (input.file === undefined) return console.log(list.join("\n"));
      throw new Error(`No original ${input.file as string}. There are:\n${list.join("\n")}`);
    }
    const place = join(session.dir, chosen.path);
    if (!existsSync(place)) {
      throw new Error(`It is not on this device. Get it with \`sowuu fetch ${session.uri}\``);
    }
    const packed = await readFile(place);
    const content = chosen.path.endsWith(".zst") ? await decompress(packed) : packed;
    if (input.out === undefined) return void process.stdout.write(content);
    const target = resolve(input.out as string);
    await writeFile(target, content);
    console.log(`Wrote ${content.length} bytes to ${target}`);
  },
});
