import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { sowuuCommand } from "@sowuu/sdk";
import { defineScript } from "@sowuu/sdk/script";
import { open } from "../../src/state.ts";

const run = promisify(execFile);

interface Subscription {
  id: string;
  extension: string;
  source: string;
  enabled: boolean;
  here: boolean;
  params: { name?: string };
}

async function startCommand(kind: string, name: string): Promise<string> {
  const add = `sowuu auto add personal-sources/${kind} name=${name}`;
  try {
    const [program, args] = sowuuCommand(["--json", "auto", "ls"]);
    const { stdout } = await run(program, args, { windowsHide: true, maxBuffer: 1024 * 1024 });
    const all = JSON.parse(stdout) as Subscription[];
    const existing = all.find(
      (s) => s.extension === "personal-sources" && s.source === kind && s.params.name === name,
    );
    if (!existing) return add;
    if (existing.here)
      return existing.enabled
        ? `sowuu auto run ${existing.id}`
        : `sowuu auto resume ${existing.id}`;
    return existing.enabled ? add : `${add} && sowuu auto resume ${existing.id}`;
  } catch {
    return add;
  }
}

export default defineScript({
  description: "Keep a preview on this device. Prints the command that starts regular checks.",
  input: {
    name: { type: "string", required: true, description: "The name used for the preview" },
    preview: {
      type: "string",
      required: true,
      description: "What try.ts printed last",
    },
  },
  async run(call) {
    const { name, preview } = call.input;
    const db = open(await call.localDir(), name);
    const source = db.source;
    if (!source?.preview || source.preview.token !== preview || source.sample === undefined)
      throw new Error("Try the source first and use its latest preview.");
    const { input, empty, context } = source;
    const { result, code } = source.preview;
    const good = { ...result, text: source.sample };
    db.save({
      input,
      name,
      empty,
      context,
      live: {
        device: call.device.id,
        // Another device can have a source of the same name.
        prefix: `${name}-${call.device.id.slice(0, 4)}`,
        code,
        good,
        forms: good.forms,
        pending: { receipt: randomUUID(), sample: good },
      },
    });
    console.log(`Kept on ${call.device.name}: ${JSON.stringify(input)}`);
    console.log("To check it hourly here, run:");
    console.log(await startCommand(input.kind, name));
  },
});
