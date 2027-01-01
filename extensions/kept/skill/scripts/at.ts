import { linkKey } from "@sowuu/sdk";
import { defineScript } from "@sowuu/sdk/script";
import { clean } from "../../src/address.ts";
import { Copy } from "../../src/copy.ts";
import {
  changesInWords,
  dayInWords,
  originInWords,
  seenInWords,
  stateInWords,
  timeInWords,
  warning,
} from "../../src/report.ts";
import { State } from "../../src/state.ts";
import { around, commentsOf, fileOf, sightings, timeOf } from "../../src/versions.ts";
import type { Sighting } from "../../src/versions.ts";

const MOST = 4000;

export default defineScript({
  description: "Say what a saved page said on a day, how sure that is, and what has changed since.",
  input: {
    url: { type: "string", required: true, description: "The address of the page" },
    date: { type: "string", required: true, description: "The day, such as 2027-01-04" },
  },

  async run(call) {
    const url = clean(call.input.url);
    const day = call.input.date;
    if (!/^\d{4}-\d\d-\d\d$/.test(day) || Number.isNaN(Date.parse(day)))
      throw new Error("Give the day like 2027-01-04.");
    if (day > new Date().toLocaleDateString("sv")) throw new Error(`${day} is in the future.`);
    const id = call.safeId(linkKey(url)!);
    const resource = await call.resources.read(`sowuu://personal/kept/${id}`);
    if (!resource) throw new Error("There is no copy of this page. Save one with keep.ts.");

    // What this device found can be missing in the copy until the next check.
    const copy = new Copy(resource, new State(await call.localDir()).found(id));
    const all = sightings(copy.checks, copy.versions);
    const { on, before, after } = around(all, day);
    const asked = dayInWords(day);
    const versionOf = (s: Sighting) => {
      const same = copy.versions.filter(
        (v) => v.hash === s.hash && v.handed === (s.how !== "checked"),
      );
      return (
        same.find((v) => timeOf(v) === s.at) ??
        same.findLast((v) => timeOf(v) <= s.at) ??
        same[0] ??
        copy.versions.find((v) => v.hash === s.hash)
      );
    };
    const show = (s: Sighting) => {
      const version = versionOf(s);
      const text = copy.textOf(version);
      if (!version || text === null)
        return console.log("(Only the check is known. Its text was not kept.)");
      const comments = copy.commentsOf(version);
      console.log(`\n${text.slice(0, MOST)}`);
      if (text.length > MOST)
        console.log(`[Cut. All of it: ${resource.dir}/${fileOf(version.name)}]`);
      if (comments) {
        console.log(`\nComments then:\n\n${comments.slice(0, MOST)}`);
        if (comments.length > MOST)
          console.log(`[Cut. All of it: ${resource.dir}/${commentsOf(version.name)}]`);
      }
      console.log("");
    };

    console.log(`# ${resource.title}`);
    console.log(warning(url));
    let then: Sighting | undefined;
    const different = on.filter((s, i) => on.findIndex((o) => o.hash === s.hash) === i);
    if (different.length > 0) {
      for (const s of different) {
        console.log(
          s.how === "handed in on"
            ? `On ${asked} the person handed in this text, without saying from which day it is:`
            : `On ${asked} it said this (${seenInWords(s)}):`,
        );
        show(s);
      }
      then = on.at(-1)!;
      if (after && after.hash !== then.hash && then.how === "checked")
        console.log(`It can have changed later that day. The next text is ${seenInWords(after)}.`);
    } else if (before && after && before.hash === after.hash) {
      console.log(
        `Probably this on ${asked}: the text was the same before and after (${seenInWords(before)}, ${seenInWords(after)}), but nobody checked between.`,
      );
      show(before);
      then = before;
    } else if (before) {
      console.log(
        `NOT KNOWN what it said on ${asked}. ${
          after
            ? `It changed at some time between two texts (${seenInWords(before)}, ${seenInWords(after)}).`
            : `Nobody checked since (${seenInWords(before)}).`
        } Before that day it said:`,
      );
      show(before);
      then = before;
    } else if (after) {
      console.log(`NOT KNOWN what it said on ${asked}. The first text is ${seenInWords(after)}.`);
      return;
    } else {
      console.log("NOT KNOWN. This copy has no history.");
      return;
    }

    const { latest } = copy;
    const version = versionOf(then);
    for (const line of stateInWords(resource)) console.log(line);
    if (!latest || !version) return;
    if (latest.hash === version.hash) {
      console.log("The copy still says the same now.");
      return;
    }
    const steps = copy.versions.filter((v) => v.name > version.name);
    console.log(
      `Now it says something else. Changes were found on: ${steps.map((v) => timeInWords(timeOf(v))).join("; ")}.`,
    );
    console.log(`The newest text, ${originInWords(latest)}, compared with the one above:`);
    console.log(changesInWords(copy, version, latest));
  },
});
