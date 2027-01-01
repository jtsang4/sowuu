import { randomUUID } from "node:crypto";
import { defineScript } from "@sowuu/sdk/script";
import { open } from "../../src/state.ts";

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
    const { input, empty, context, detailCache } = source;
    const { result, code, details, detailErrors } = source.preview;
    const good = {
      ...result,
      text: source.sample,
      ...(details && { details }),
      ...(detailErrors && { detailErrors }),
    };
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
        ...(detailCache && { detailCache }),
        pending: { receipt: randomUUID(), sample: good },
      },
    });
    console.log(`Kept on ${call.device.name}: ${JSON.stringify(input)}`);
    console.log("To check it hourly here, run:");
    console.log(`sowuu auto add personal-sources/${input.kind} name=${name}`);
  },
});
