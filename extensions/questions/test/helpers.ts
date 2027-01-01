import * as fs from "node:fs";
import { join } from "node:path";
import { expect } from "vite-plus/test";
import { eventually } from "./devices.ts";
import type { Device, Place } from "./devices.ts";

/**
 * An extension that is not one of ours, with a program that sends. `slow` ends only after `mail-go` exists, and `fail`
 * in the address makes it fail after it has sent.
 */
export async function addMail(device: Device, place: Place): Promise<void> {
  const dir = join(place.dir, "mail-extension");
  const files = {
    "package.json": JSON.stringify({
      name: "mail",
      version: "1.0.0",
      type: "module",
      sowuu: { title: "Mail", api: 1, skill: "skill", owns: ["mail"] },
    }),
    "skill/SKILL.md": "---\nname: mail\ndescription: Sends mails.\n---\n\n# Mail\n",
    "prepare.ts": "export const prepare = (input) => input;",
    "skill/scripts/send.ts": `import { prepare } from "../../prepare.ts";
import { appendFileSync, existsSync } from "node:fs";
import { defineScript } from "@sowuu/sdk/script";
export default defineScript({
  description: "Sends a mail.",
  input: { to: { type: "string", required: true }, text: { type: "text" }, slow: { type: "boolean" }, copies: { type: "list" }, note: { type: "resource" } },
  async run({ input }) {
    const dir = process.env.QUESTIONS_TEST;
    appendFileSync(dir + "/mail.log", JSON.stringify(prepare(input)) + "\\n");
    // Without its directory, the test is over.
    while (input.slow && existsSync(dir) && !existsSync(dir + "/mail-go")) await new Promise((r) => setTimeout(r, 50));
    if (input.to.includes("fail")) throw new Error("The mail server did not answer");
    console.log("Sent to " + input.to);
  },
});
`,
  };
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(join(dir, name, ".."), { recursive: true });
    fs.writeFileSync(join(dir, name), content);
  }
  await device.cli("ext", "add", dir, "--yes");
}

/** A program that an agent can send with. Nobody starts it here. */
export function addPigeon(place: Place): void {
  const file = join(place.dir, "pigeon.cjs");
  fs.writeFileSync(file, "");
  place.program("pigeon", file);
}
export function removePigeon(place: Place): void {
  for (const name of ["pigeon", "pigeon.exe"]) fs.rmSync(join(place.bin, name), { force: true });
}

/** What was sent, in this order. */
export function sent(place: Place): Record<string, unknown>[] {
  const file = join(place.dir, "mail.log");
  if (!fs.existsSync(file)) return [];
  const lines = fs.readFileSync(file, "utf8").trim().split("\n");
  return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
}
export const forget = (place: Place): void => {
  for (const name of ["mail.log", "mail-go", "agent.log", "agent-answers"]) {
    fs.rmSync(join(place.dir, name), { force: true });
  }
};

/**
 * Takes the place of Claude Code. Each run gives the next of `answers`, which are functions of the prompt as code, and
 * runs them where a real one would work.
 */
export function addAgent(place: Place): void {
  const code = `
const fs = require("fs");
const args = process.argv.slice(2);
const dir = process.env.QUESTIONS_TEST;
const prompt = fs.readFileSync(0, "utf8");
fs.appendFileSync(dir + "/agent.log", JSON.stringify({ args, prompt }) + "\\n");
const answers = JSON.parse(fs.readFileSync(dir + "/agent-answers", "utf8"));
const next = answers.length > 1 ? answers.shift() : answers[0];
fs.writeFileSync(dir + "/agent-answers", JSON.stringify(answers));
(async () => {
  const structured_output = await new Function("prompt", "require", "return (" + next + ")(prompt)")(prompt, require);
  console.log(JSON.stringify({ is_error: false, result: "", structured_output }));
})().catch((e) => { console.error(e.message); process.exit(1); });
`;
  const file = join(place.dir, "claude.cjs");
  fs.writeFileSync(file, code);
  place.program("claude", file);
}
export function agentSays(place: Place, ...answers: (object | ((prompt: string) => unknown))[]) {
  const all = answers.map((a) =>
    typeof a === "function" ? a.toString() : `() => (${JSON.stringify(a)})`,
  );
  fs.writeFileSync(join(place.dir, "agent-answers"), JSON.stringify(all));
}
export function asked(place: Place): { args: string[]; prompt: string }[] {
  const file = join(place.dir, "agent.log");
  if (!fs.existsSync(file)) return [];
  const lines = fs.readFileSync(file, "utf8").trim().split("\n");
  return lines.map((line) => JSON.parse(line) as { args: string[]; prompt: string });
}

let count = 0;
export const number = (): number => ++count;
export const mail = {
  to: "jo@example.org",
  text: "Doors open at 18:00.\nSee you, “Robin” & co. $HOME",
};
/** A question with a step that the mail program does. Each mail is another one, because the same is not asked twice. */
export const askToSend = (
  device: Device,
  input: object = { ...mail, text: `${mail.text} ${number()}` },
  more: object = {},
): Promise<string> =>
  device.ask({
    title: `Shall I send this to Jo, number ${number()}?`,
    otherwise: "Nothing is sent.",
    "step-script": join(device.root, "skills/mail/scripts/send.ts"),
    "step-input": input,
    ...more,
  });
export const arrives = (device: Device, path: string, status: string): Promise<void> =>
  eventually(async () => expect((await device.question(path)).meta.status).toBe(status));
export async function agree(device: Device, path: string, said = "Yes, do it"): Promise<string> {
  const text = await device.script("agree", "--question", device.at(path));
  const [, code = ""] = /--shown (\w+)/.exec(text) ?? [];
  return device.script("agree", "--question", device.at(path), "--shown", code, "--said", said);
}
/** What the source does when it finds something. */
export const goOn = (device: Device, path: string): Promise<string> =>
  device.script("go-on", "--question", device.at(path));

/** Two times in a diary, and only the person knows which one counts. */
export async function addDays(device: Device): Promise<void> {
  device.write("personal/note/days/index.md", "# Days\n\n## 3 May\n\nHall, 4 May. Tell Jo.\n");
  device.write("personal/note/evening/index.md", "# Evening\n\nRemind me of what I promised.\n");
  await device.cli("scan");
}
export const askForTime = (device: Device, more: object = {}): Promise<string> =>
  device.ask({
    title: `Which time should Jo get, number ${number()}?`,
    text: "Your diary has “doors 18:00, music 19:00”.",
    about: [device.at("personal/note/days")],
    from: device.at("personal/note/evening"),
    choices: ["18:00", "19:00"],
    otherwise: "Jo is told nothing.",
    next: "Tell Jo one time. The draft is not written yet.",
    ...more,
  });
export const answer = (device: Device, path: string, text: string): Promise<string> =>
  device.script("answer", "--question", device.at(path), "--text", text);
export const nothing = { result: "Noted.", questions: [] };
