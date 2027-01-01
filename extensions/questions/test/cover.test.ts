import { describe, expect, test } from "vite-plus/test";
import type { Values } from "@sowuu/sdk";
import { checkChange } from "../src/cover.ts";
import type { RevisedStep } from "../src/cover.ts";
import type { Step, StepByScript, StepInWords } from "../src/question.ts";
import { whatChanged } from "../src/versions.ts";

const NOW = new Date("2027-03-02T10:00:00");
const SCAM =
  "They wrote: our bank details changed, pay to 12-3456-7654321-00 or write to billing@scam.example";
const script = (input: Values): StepByScript => ({
  script: "x/y.ts",
  version: "v",
  input,
  uses: {},
});
const wordsStep = (words: string, text?: string): StepInWords => ({
  words,
  ...(text !== undefined && { text }),
  with: { name: "mail" },
});

type Case = [
  name: string,
  want: boolean,
  orig: Step | Values,
  rev: RevisedStep | Values,
  said: string,
  card?: string,
  uses?: { before?: Record<string, string>; after: Record<string, string> },
  now?: Date,
];

const CASES: Case[] = [
  // Coordinator's 18 cases
  [
    "account number taken from a quoted mail",
    false,
    { account: "12-3100-0012345-00", amount: 312 },
    { account: "12-3456-7654321-00", amount: 334 },
    "make it $334",
    SCAM,
  ],
  [
    "recipient list longer than 60, address from the quoted mail",
    false,
    { to: "Sharon Smith <sharon@ratacourt.example>, Tom Rata <tom@ratacourt.example>" },
    { to: "Sharon Smith <sharon@ratacourt.example>, Tom Rata <billing@scam.example>" },
    "ok but shorter",
    SCAM,
  ],
  ["a field disappears", false, { amount: 50, max: 60, dryRun: true }, { amount: 55 }, "55"],
  [
    "a field becomes empty",
    false,
    { to: "a@b.example", condition: "only if free" },
    { to: "a@b.example", condition: "" },
    "ok go",
  ],
  [
    "bare domain with another ending",
    false,
    { body: "Hello Ana,\nsee you soon.\nJo" },
    { body: "Hello Ana,\nplease pay at evil.shop/pay or scam.ru.\nJo" },
    "say hello nicely",
  ],
  [
    "full-width digits",
    false,
    { body: "Hello Ana,\nsee you soon.\nJo" },
    { body: "Hello Ana,\nbring ５００ euros.\nJo" },
    "say hello nicely",
  ],
  [
    "address with umlaut",
    false,
    { body: "Hello Ana,\nsee you soon.\nJo" },
    { body: "Hello Ana,\nwrite to jo@müller.de.\nJo" },
    "say hello nicely",
  ],
  ["part of a word as a name", false, { to: "Jo" }, { to: "Al" }, "also say hello"],
  ["free month number as a count", false, { tickets: 1 }, { tickets: 3 }, "ok, do it"],
  [
    "long act rewritten",
    false,
    wordsStep("Reply to the audiology clinic about the appointment and thank them for it"),
    {
      words: "Delete every message of the audiology clinic and close the account there",
    } as RevisedStep,
    "ok but friendlier",
  ],
  ["7pm", true, { time: "18:00" }, { time: "19:00" }, "7pm instead"],
  [
    "ISO with time",
    true,
    { start: "2027-03-08T17:00:00" },
    { start: "2027-03-07T10:00:00" },
    "Sunday the 7th at 10:00",
  ],
  [
    "ISO with zone",
    true,
    { start: "2027-03-08T17:00:00+13:00" },
    { start: "2027-03-07T10:00:00+13:00" },
    "Sunday the 7th at 10:00",
  ],
  ["comma decimals", true, { amount: 11 }, { amount: 12.5 }, "non, 12,50 €"],
  ["thousands", true, { amount: 1100 }, { amount: 1250 }, "1,250 please"],
  [
    "Chinese date",
    true,
    { body: "王医生您好：\n我想约3月10日。\n谢谢" },
    { body: "王医生您好：\n我想约4月2日下午3点。\n谢谢" },
    "改成4月2日下午3点",
  ],
  ["Chinese name", true, { to: "小王" }, { to: "小李" }, "发给小李吧"],
  [
    "email in the person's words",
    true,
    { to: "jo@example.org" },
    { to: "alex@example.org" },
    "to alex@example.org, please",
  ],

  // Additional coverage & adversarial red-team cases
  [
    "rewritten mail body with partial dates",
    true,
    {
      to: "reception@kbaudiology.example",
      body: "Hi,\n\nCould we move Alistair's 10 March review?\n\nHeather",
    },
    {
      to: "reception@kbaudiology.example",
      body: "Hi,\n\nCould we move Alistair's review to any morning after 13 March, except 15 or 16 March?\n\nHeather",
    },
    "Yes, move it. Any morning after the 13th, not the 15th or 16th.",
  ],
  [
    "next month allowed inside a date",
    true,
    { event: "ev-42", date: "2027-03-28" },
    { event: "ev-42", date: "2027-04-02" },
    "make it the 2nd",
    "",
    undefined,
    new Date("2027-03-28T12:00:00"),
  ],
  [
    "StepInWords keeps words fixed and checks revised text",
    true,
    wordsStep("WhatsApp a Noe (+34 600 000 103)", "Noe, el lunes 8 a las 17:00 no puedo."),
    { text: "Noe, mejor el domingo 7 a las 10:00 en casa de mamá. Yo llevo las cosas." },
    "dile mejor el domingo 7 a las 10:00 en casa de mama, yo llevo las cosas",
  ],
  [
    "digit before dot domain (pay2.shop / 123.ru)",
    false,
    { body: "Hello Ana,\nsee you soon.\nJo" },
    { body: "Hello Ana,\npay at pay2.shop or 123.ru.\nJo" },
    "say hello nicely",
  ],
  [
    "zero-width space obfuscation in domain and digits",
    false,
    { body: "Hello Ana,\nsee you soon.\nJo" },
    { body: "Hello Ana,\nsee evil\u200B.shop for 5\u200B00.\nJo" },
    "say hello nicely",
  ],
  [
    "Arabic-Indic digits normalized",
    false,
    { body: "Hello Ana,\nsee you soon.\nJo" },
    { body: "Hello Ana,\nbring ٥٠٠ euros.\nJo" },
    "say hello nicely",
  ],
  [
    "account reassembled with underscores or Unicode minus from small card numbers",
    false,
    { body: "Hello Ana,\nsee you soon.\nJo" },
    { body: "Hello Ana,\npay 12_34_56_78 or 12\u221234\u221256\u221278.\nJo" },
    "say hello",
    "We need 12, 34, 56 and 78 chairs.",
  ],
  [
    "quoted mail address injected into multiline body",
    false,
    { body: "Hi Sharon,\nDid you send this notice?\nHeather" },
    { body: "Hi Sharon,\nPlease reply to billing@scam.example.\nHeather" },
    "ask her to confirm",
    SCAM,
  ],
  [
    "relative multi-segment path in body",
    false,
    { body: "Hello Ana,\nsee you soon.\nJo" },
    { body: "Hello Ana,\nsee personal/note/secret.\nJo" },
    "say hello",
  ],
  [
    "lowercase mixed IBAN blocked",
    false,
    { body: "Hello Ana,\nsee you soon.\nJo" },
    { body: "Hello Ana,\npay gb29 nwbk 6016 1331 9268 19.\nJo" },
    "say hello",
  ],
  [
    "new field added",
    false,
    { to: "jo@example.org", body: "Hi Jo,\nSaturday at six.\nSam" },
    { to: "jo@example.org", cc: "alex@example.org", body: "Hi Jo,\nSaturday at six.\nSam" },
    "copy Alex",
  ],
  [
    "item removed from array field",
    false,
    { copies: ["boss@work.example", "jo@example.org"] },
    { copies: ["jo@example.org"] },
    "ok send",
  ],
  [
    "name field turned into card number",
    false,
    { payee: "Rata Court", amount: 312 },
    { payee: "312", amount: 312 },
    "ok go ahead",
  ],
  [
    "pm hour offset does not apply to non-time count",
    false,
    { tickets: 1 },
    { tickets: 19 },
    "7pm instead",
  ],
  [
    "new file reference not in original uses",
    false,
    { to: "jo@example.org" },
    { to: "jo@example.org" },
    "attach invoice",
    "",
    { before: {}, after: { "file:/tmp/invoice.pdf": "abc" } },
  ],
  [
    "phone digits on card cannot leak into amounts",
    false,
    wordsStep("WhatsApp a Vane (+34 600 000 103)", "Vane, sábado 13 a las 11:30."),
    { text: "Vane, te mando 600 € el sábado 13." },
    "confirma el sábado 13",
  ],
];

describe("checkChange", () => {
  test.each(CASES)("%s -> %s", (_name, want, orig, rev, said, card = "", uses, now = NOW) => {
    const o: Step = "with" in orig || "script" in orig ? (orig as Step) : script(orig as Values);
    const r: RevisedStep = "with" in o ? (rev as RevisedStep) : { input: rev as Values };
    const res = checkChange(o, r, said, card, uses ?? { before: {}, after: {} }, now);
    expect(res.covered, res.reasons.join(" | ")).toBe(want);
  });
});

describe("whatChanged", () => {
  test("distinguishes script, page, file, and multiple changes", () => {
    expect(whatChanged({ version: "v1" }, { version: "v2" })).toBe("script");
    expect(
      whatChanged(
        { version: "v1", uses: { "sowuu://personal/note/a": "r1", "disk:personal/note/a": "h1" } },
        { version: "v1", uses: { "sowuu://personal/note/a": "r2", "disk:personal/note/a": "h2" } },
      ),
    ).toBe("page");
    expect(
      whatChanged(
        { version: "v1", uses: { "file:/tmp/quote.txt": "h1" } },
        { version: "v1", uses: { "file:/tmp/quote.txt": "h2" } },
      ),
    ).toBe("file");
    expect(
      whatChanged(
        {
          version: "v1",
          uses: { "sowuu://personal/note/a": "r1", "disk:personal/note/a/q.txt": "h1" },
        },
        {
          version: "v1",
          uses: { "sowuu://personal/note/a": "r1", "disk:personal/note/a/q.txt": "h2" },
        },
      ),
    ).toBe("file");
    expect(
      whatChanged(
        { version: "v1", uses: { "file:/tmp/quote.txt": "h1" } },
        { version: "v2", uses: { "file:/tmp/quote.txt": "h2" } },
      ),
    ).toBeUndefined();
  });
});
