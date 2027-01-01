import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { defineScript } from "@sowuu/sdk/script";
import { approval, directory, schedule } from "../../src/schedule.ts";
import { sowuu } from "../../src/sowuu.ts";

export default defineScript({
  description: "Let a limited agent look after a wish on this device when there is news.",
  input: {
    title: { type: "string", description: "Name for a new note" },
    text: { type: "text", description: "The person's words, saved in a new note" },
    wish: { type: "resource", description: "An existing note, card or other text instead" },
    at: { type: "string", description: "Local time, for example 19:00" },
    days: { type: "list", description: "Days for --at, for example mon,wed,fri" },
    when: { type: "string", description: "Instead of a time, watch a directory such as card" },
    limit: { type: "number", default: 6, description: "Most starts in a day, including retries" },
  },
  async run({ input, device, resources, skillDir, settings }) {
    const { text, wish, title, at, days, limit } = input;
    if (!!text?.trim() === !!wish) throw new Error("Give either --text or --wish <path>");
    const root = resolve(skillDir, "../..");
    const when = input.when && directory(root, input.when);
    const plan = schedule({ at: at ?? null, days: days ?? [], when: when ?? null, limit });
    if (!("changes" in resources))
      throw new Error("Update Sowuu to track changes before starting a routine");
    const daily = (await settings.get("dailyLimit")) as number;
    const { installed } = JSON.parse(await sowuu(["--json", "service", "status"]));
    const uri =
      wish ??
      (
        await resources.write(`sowuu://personal/note/${randomUUID()}`, {
          title: title?.trim() || text!.trim().split("\n")[0]!.slice(0, 80),
          body: text!,
        })
      ).uri;
    const note = await resources.read(uri);
    if (!note || note.conflicted) throw new Error("Choose an existing wish without conflicts");
    const args = [`wish=${uri}`, `approved=${approval(note)}`, `limit=${limit}`];
    if (at) args.push(`at=${at}`);
    if (days) args.push(`days=${days.join(",")}`);
    if (plan.when) args.push(`when=${plan.when}`);
    const { id } = JSON.parse(await sowuu(["--json", "sub", "add", "routines/routine", ...args]));
    console.log(note.dir);
    console.log(`“${note.body.trim() || note.title}”`);
    console.log(`Runs on ${device.name} ${plan.text}, starting with new changes only.`);
    console.log(
      `Your agent can edit your context. It runs with limited rights plus any tools you allowed on this device. It asks before sending, spending or doing anything irreversible.`,
    );
    console.log(
      `Up to ${limit} starts a day, ${daily} across all routines on this device. It runs while awake and catches up once after sleep.`,
    );
    if (!installed) console.log("For automatic startup at login, use sowuu service install.");
    console.log(`To stop it, run sowuu sub set ${id} --pause`);
    // The first check saves the starting point before the person makes another edit.
    await sowuu(["sub", "run", id]);
  },
});
