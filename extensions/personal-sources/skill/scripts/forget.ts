import { defineScript } from "@sowuu/sdk/script";
import { open } from "../../src/state.ts";

export default defineScript({
  description:
    "Delete the approval, the conversion and the samples of a source from this device. Entries stay.",
  input: {
    name: { type: "string", required: true, description: "The name of the source or the preview" },
  },
  async run(call) {
    const { name } = call.input;
    const db = open(await call.localDir(), name);
    if (!db.source) throw new Error(`There is no source or preview called ${name} on this device.`);
    db.forget();
    console.log(`Forgot ${name}. Nothing reads it on ${call.device.name} any more.`);
    if (db.source.live)
      console.log("Remove its subscription too: see sowuu auto ls, then sowuu auto rm <id>.");
    if (db.source.input.kind === "web" && db.source.input.header)
      console.log(
        `Its key is still here. sowuu ext secret personal-sources ${name} --remove deletes it.`,
      );
  },
});
