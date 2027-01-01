import type { Resource } from "@sowuu/sdk";
import { ANSWER } from "./answer.ts";
import type { Said } from "./answer.ts";
import { askedIn, isScript } from "./question.ts";
import type { Step } from "./question.ts";

const quoted = (text: string) => text.replace(/^/gm, "    ");

/** Everything that would be done, as text. */
export function describeStep(step: Step): string {
  if (!isScript(step)) {
    return [
      `An agent does this, and could deviate from it: ${step.words}`,
      ...(step.text ? ["", "The exact text:", "", quoted(step.text)] : []),
    ].join("\n");
  }
  return [
    ...(step.words ? [step.words, ""] : []),
    `Sowuu runs ${step.script} with exactly these values:`,
    "",
    ...Object.entries(step.input).map(
      ([name, value]) =>
        `    ${name}: ${typeof value === "string" ? value.replaceAll("\n", "\n      ") : JSON.stringify(value)}`,
    ),
  ].join("\n");
}

/** A question with what was said about it, for an agent. */
export function describeQuestion(question: Resource, said: Said[]): string {
  const { choices = [], otherwise, step } = askedIn(question);
  const about = (Array.isArray(question.meta.about) ? question.meta.about : []) as string[];
  return [
    `Question: ${question.title}`,
    ...(question.body.trim() ? [question.body.trim()] : []),
    ...(about.length > 0 ? [`It is about: ${about.join(" ")}`] : []),
    ...(choices.length > 0 ? [`Offered answers: ${choices.join(" | ")}`] : []),
    `Without an answer: ${otherwise}`,
    ...(step ? ["", "It proposed this step:", describeStep(step)] : []),
    "",
    ...said.map(({ file, text, time }) => {
      const who = ANSWER.test(file) ? "The person said" : "What came of it";
      return `${who}${time ? ` on ${time}` : ""}:\n${quoted(text)}`;
    }),
  ].join("\n");
}
