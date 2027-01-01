import type { Resource, Values } from "@sowuu/sdk";
import { ANSWER } from "./answer.ts";
import type { Said } from "./answer.ts";
import { askedIn, isScript } from "./question.ts";
import type { Step, Yours } from "./question.ts";

const quoted = (text: string) => text.replace(/^/gm, "    ");
const exactly = (text?: string) => (text ? ["", "The exact text:", "", quoted(text)] : []);
const listed = (values: Values) =>
  Object.entries(values).map(
    ([name, value]) =>
      `    ${name}: ${typeof value === "string" ? value.replaceAll("\n", "\n      ") : JSON.stringify(value)}`,
  );

/** Everything that would be done, as text. */
export function describeStep(step: Step): string {
  if (!isScript(step)) {
    return [
      `An agent does this with ${step.with.path ?? step.with.name}, and could deviate from it: ${step.words}`,
      ...exactly(step.text),
    ].join("\n");
  }
  return [
    ...(step.words ? [step.words, ""] : []),
    `Sowuu runs ${step.script} with exactly these values:`,
    "",
    ...listed(step.input),
  ].join("\n");
}

/** What the person was asked to do. Only they can say whether they did. */
export const describeYours = ({ words, text, input = {}, missing }: Yours): string =>
  [
    `This is for the person to do, and not for an agent: ${words}`,
    ...(missing ? [`(${missing} should do it, and is not there now.)`] : []),
    ...exactly(text),
    ...listed(input),
  ].join("\n");

/** A question with what was said about it, for an agent. */
export function describeQuestion(question: Resource, said: Said[]): string {
  const { choices = [], otherwise, step, yours } = askedIn(question);
  const about = (Array.isArray(question.meta.about) ? question.meta.about : []) as string[];
  return [
    `Question: ${question.title}`,
    ...(question.body.trim() ? [question.body.trim()] : []),
    ...(about.length > 0 ? [`It is about: ${about.join(" ")}`] : []),
    ...(choices.length > 0 ? [`Offered answers: ${choices.join(" | ")}`] : []),
    `Without an answer: ${otherwise}`,
    ...(step ? ["", "It proposed this step:", describeStep(step)] : []),
    ...(yours ? ["", describeYours(yours)] : []),
    "",
    ...said.map(({ file, text, time }) => {
      const who = ANSWER.test(file) ? "The person said" : "What came of it";
      return `${who}${time ? ` on ${time}` : ""}:\n${quoted(text)}`;
    }),
  ].join("\n");
}
