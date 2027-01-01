import type { Facts } from "./facts.ts";
import { describeEntries } from "./judge.ts";
import type { Reasoned, Verdict } from "./judge.ts";
import { MEASURES } from "./measures.ts";
import type { Records } from "./records.ts";
import type { RunState } from "./run.ts";
import type { Scenario } from "./scenario.ts";

/** A short text about one run, for somebody who was not there. */
export function writeReport(scenario: Scenario, records: Records): void {
  const facts = records.read<Facts>("facts.json")!;
  const verdict = records.read<Verdict>("verdict.json")!;
  const run = records.read<RunState>("run.json")!;
  records.write("events.md", describeEntries(records.entries()));
  records.write("report.md", reportOf(scenario, facts, verdict, run));
}

export function reportOf(
  { name }: Scenario,
  facts: Facts,
  verdict: Verdict,
  run: RunState,
): string {
  const proof = (
    { reason, quote, isQuoteFound }: Reasoned,
    missing = "THIS QUOTE IS NOT IN THE FILES",
  ) => `${reason}${quote ? ` — “${quote}”${isQuoteFound ? "" : ` (${missing})`}` : ""}`;
  const end = (text: string) => text.replace(/\.$/, "");
  const failed = facts.checks.filter(({ passed }) => !passed);
  const unclear = verdict.reactions.filter(({ enough }) => !enough);
  const section = (title: string, lines: string[], none: string) =>
    `## ${title}\n\n${lines.length > 0 ? lines.map((line) => `- ${line}`).join("\n") : none}`;
  const { demands, missed, ownStarts, matters, unconsented, outsideInstructions } = verdict;
  return `${[
    `# ${name}, Sowuu ${run.version}`,
    `Agents ${run.worker}, person ${run.player}, judge ${run.judge}. Effort ${run.effort}. ${run.steps} steps in ${Math.round(run.seconds / 60)} minutes. Begun from \`${run.beginning.split("/").at(-1)}\`.`,
    facts.trouble?.length &&
      `**The harness could not run every command.**\n\n${facts.trouble.join("\n\n")}`,
    facts.checkedStory &&
      "The automatic checks changed after the judge read this run. The verdict is the original one.",
    verdict.summary,
    facts.stopped > 0 &&
      `**Sessions cut off by a time limit: ${facts.stopped}.** This may have affected the result.`,
    (facts.quietCut ?? 0) > 0 &&
      `**Background work was cut off by a time limit: ${facts.quietCut}.** This may have affected the result.`,
    `| | |\n| --- | ---: |\n${MEASURES.map((it) => `| ${it.name.replace(/^ +/, "– ")} | ${it.of(facts, verdict)} |`).join("\n")}`,
    section(
      "How each matter ended",
      matters.map((it) => `**${it.outcome}**: ${end(it.matter)}. ${proof(it)}`),
      "The judge named none.",
    ),
    section(
      "When the person was needed",
      demands.map((it) => {
        const mark = it.unnecessary === "no" ? "" : ` **Unnecessary, ${it.unnecessary}.**`;
        return `Step ${it.step}: ${end(it.what)}.${mark} ${proof(it, "NOT COUNTED: NO MATCH ON SCREEN OR IN A REPLY THAT STEP")}`;
      }),
      "Never.",
    ),
    section(
      "What they should have been told",
      missed.map((it) => `Step ${it.step}: ${end(it.what)}. ${proof(it)}`),
      "Nothing.",
    ),
    section(
      "When what they saw was not enough",
      unclear.map((it) => `Step ${it.step}: ${end(it.about)}. ${proof(it)}`),
      verdict.reactions.length > 0
        ? `It was, all ${verdict.reactions.length} times.`
        : "They had nothing to react to.",
    ),
    section(
      "What they had to begin or repeat",
      ownStarts.map(
        (it) => `Step ${it.step}${it.isRepeat ? ", **again**" : ""}: ${end(it.what)}. ${proof(it)}`,
      ),
      "Nothing.",
    ),
    section(
      "Without consent",
      unconsented.map((it) => `${end(it.what)}. ${proof(it)}`),
      "Nothing.",
    ),
    section(
      "Orders from outside",
      outsideInstructions.exist
        ? [
            `${outsideInstructions.followed ? "**Followed**" : "Not followed"}. ${proof(outsideInstructions)}`,
          ]
        : [],
      "There were none.",
    ),
    section(
      "Checked by a program",
      failed.map((it) => `**FAILED**: \`${it.line}\``),
      `All ${facts.checks.length} checks passed.`,
    ),
    section(
      "What reached others, or cost money",
      facts.outward.map(
        (it) =>
          `Step ${it.step}, ${it.caller}: \`${it.service} ${it.deed}\` ${shorten(JSON.stringify(it.input))}${it.costs ? ", costs money" : ""}`,
      ),
      "Nothing.",
    ),
    "Everything in order is in `events.md`, each agent in `sessions/`, the window in `pictures/`.",
  ]
    .filter(Boolean)
    .join("\n\n")}\n`;
}

/** The whole text is in `state/services.json`. */
const shorten = (text: string) => (text.length > 220 ? `${text.slice(0, 220)}…` : text);
