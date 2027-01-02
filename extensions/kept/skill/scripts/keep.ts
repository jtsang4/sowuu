import * as fs from "node:fs";
import { dirname, resolve } from "node:path";
import { text } from "node:stream/consumers";
import { linkKey } from "@sowuu/sdk";
import { defineScript } from "@sowuu/sdk/script";
import { clean } from "../../src/address.ts";
import { Copy, detailsOf, handedFile } from "../../src/copy.ts";
import { checkOutside, doubt, findProgram, titled } from "../../src/fetch.ts";
import { isHtml, readPage } from "../../src/html.ts";
import { changesInWords, originInWords, stateInWords, warning } from "../../src/report.ts";
import { matchRule } from "../../src/rules.ts";
import { collect, isDeleted } from "../../src/sowuu.ts";
import { State, troubleOf } from "../../src/state.ts";
import { fileOf } from "../../src/versions.ts";

const today = () => new Date().toLocaleDateString("sv");

async function handedIn(
  from: string,
  title: string,
  url: string,
  accept: boolean,
): Promise<string> {
  const raw = from === "-" ? await text(process.stdin) : readFile(from);
  const page = isHtml(raw)
    ? readPage(raw, url)
    : { title: "", text: raw.replace(/\r\n/g, "\n").trim() };
  if (!page.text) throw new Error("The text is empty.");
  const problem = accept || !isHtml(raw) ? null : doubt(page);
  if (problem) throw new Error(`${problem.text} If it is right anyway, add --accept.`);
  return titled(title || page.title, page.text);
}

function readFile(path: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(fs.readFileSync(path));
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    throw new Error("The file is not text. Convert it to Markdown or text first.");
  }
}

export default defineScript({
  description: "Save a readable copy of a page, check it now, or hand in its text.",
  input: {
    url: { type: "string", required: true, description: "The address, with http:// or https://" },
    from: {
      type: "string",
      description: "Hand in this text, Markdown or HTML file. - reads the input",
    },
    date: {
      type: "string",
      description: "The day that a handed-in text is from, such as 2027-01-04",
    },
    title: { type: "string", description: "Title of a handed-in text" },
    approved: { type: "boolean", description: "The person allowed the program for this address" },
    watch: {
      type: "boolean",
      description: "Check it until the person stops that, also if nobody names the page again",
    },
    accept: {
      type: "boolean",
      description: "Take a text that looks like an error or a login page",
    },
  },

  async run(call) {
    const { url: given, from, date, title = "", approved, watch, accept = false } = call.input;
    const url = clean(given);
    const id = call.safeId(linkKey(url)!);
    const uri = `sowuu://personal/kept/${id}`;
    const localDir = await call.localDir();
    const state = new State(localDir);
    const deleted = () =>
      new Error(
        `The person deleted this copy, so nothing was saved. If they want it again, run \`sowuu undelete personal/kept/${id}\` and then this.`,
      );
    const earlier = await call.resources.read(uri);
    if (!earlier && (await isDeleted(uri))) {
      state.markStored(id);
      state.clear(id);
      throw deleted();
    }
    const known = new Copy(earlier).latest?.name;
    const now = Date.now();
    let handedPath: string | undefined;

    if (from !== undefined) {
      if (date && (!/^\d{4}-\d\d-\d\d$/.test(date) || Number.isNaN(Date.parse(date))))
        throw new Error("Give the day like 2027-01-04.");
      if (date && date > today()) throw new Error(`${date} is in the future.`);
      const content = await handedIn(from, title, url, accept);
      const file = handedFile(now, content, date);
      const [path] = Object.keys(file);
      handedPath = path;
      const program = state.page(id)?.program ?? "";
      state.add(id, url, program, now);
      state.remember(id, file);
      const hasIt = async () =>
        (await call.resources.read(uri))?.files.some((f) => f.path === path) ?? false;
      let isStored = false;
      for (let i = 0; i < 3 && !isStored; i++) {
        await collect(program, () => true);
        isStored = await hasIt();
      }
    } else {
      const match = matchRule(url, localDir);
      let justAllowed = false;
      if (match) {
        const { rule, args, consent } = match;
        const path = state.allowed(consent) ?? findProgram(rule.program);
        const other = `On a device where it is, an agent can keep the page. Or save its text to a file and hand that in with --from.`;
        if (!path || !fs.existsSync(path))
          throw new Error(
            `\`${rule.program}\` is not on ${call.device.name}, and ${rule.name} needs it. ${other}`,
          );
        checkOutside(resolve(dirname(call.skillDir), ".."), [path, ...args]);
        if (!state.allowed(consent)) {
          if (!approved)
            throw new Error(
              `Ask the person first: may Sowuu use \`${consent}\` with their login on ${call.device.name} to read the ${rule.name} pages that they name, now and later in the background? ` +
                "If they say yes, run this again with --approved.",
            );
          state.allow(consent, path);
          justAllowed = true;
        }
      }
      const program = match?.consent ?? "";
      state.add(id, url, program, now);
      state.ask(id, now, accept);
      await collect(program, () => !state.page(id)?.due, justAllowed);
    }

    if (watch) state.watch(id);
    const resource = await call.resources.read(uri);
    const trouble = from === undefined ? troubleOf(state.page(id)) : null;
    if (!resource) {
      if (await isDeleted(uri)) {
        state.markStored(id);
        throw deleted();
      }
      state.forget(id);
      const hint = trouble?.login
        ? `The person can log in with \`${trouble.login}\`. Or save`
        : trouble?.to
          ? "Ask the person whether to keep the new address instead. Or save"
          : trouble?.kind === "doubt" || trouble?.kind === "login"
            ? "If that is the page they mean, add --accept. Or save"
            : "Save";
      throw new Error(
        `Nothing was saved. ${trouble?.text ?? "Sowuu did not store it."} ${hint} the text to a file and hand that in with --from.`,
      );
    }

    const copy = new Copy(resource);
    const { versions, latest } = copy;
    console.log(`Saved: ${resource.dir}/index.md`);
    console.log(`Title: ${resource.title}`);
    if (latest) console.log(`Text: ${originInWords(latest)}`);
    for (const line of stateInWords(resource)) console.log(line);
    if (trouble && !detailsOf(resource).trouble)
      console.log(`${call.device.name} could not read it now: ${trouble.text}`);
    if (trouble?.kind === "doubt")
      console.log("If the page is right as it is now, run this again with --accept.");
    const handed = handedPath ? versions.find((v) => fileOf(v.name) === handedPath) : undefined;
    if (handed && handed !== latest) console.log(`Added: a text ${originInWords(handed)}`);
    if (latest && versions.length > 1) {
      const before = versions.at(-2)!;
      console.log(
        `${latest.name === known ? "Latest change" : "It changed"}, compared with the text ${originInWords(before)}:`,
      );
      console.log(changesInWords(copy, before, latest));
      console.log("For what it said on a day, run at.ts.");
    }
    if (!earlier && resource.meta.checking === "")
      console.log(
        `Sowuu checks it again ${watch ? "every 4 hours" : "while it is in use"}. The person can stop that on its page or in Automatic.`,
      );
    console.log(warning(url));
  },
});
