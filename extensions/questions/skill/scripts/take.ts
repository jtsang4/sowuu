import type { Values } from "@sowuu/sdk";
import { defineScript } from "@sowuu/sdk/script";
import { applyCheckedRevision } from "../../src/agent.ts";
import { saidIn } from "../../src/answers.ts";
import { agreedIn, declineStep, finish, workingIn } from "../../src/changes.ts";
import type { RevisedStep } from "../../src/cover.ts";
import { describeQuestion } from "../../src/describe.ts";
import { isScript, NEXT, storedIn } from "../../src/question.ts";
import { begin, claimAnswers, runScript, tidy } from "../../src/step.ts";

export default defineScript({
  description:
    "Takes a question that was answered or agreed to, so that nobody else goes on from it, and prints everything about it. With --result, it notes what came of it.",
  input: {
    question: {
      type: "resource",
      of: "question",
      required: true,
      description: "Path of the question",
    },
    result: {
      type: "text",
      description: "What came of it, in one or two sentences for the person",
    },
    revised: {
      type: "text",
      description:
        "For an agreed step with a change: revised input JSON (script) or {text} JSON, checked by Sowuu before running",
    },
    decline: {
      type: "text",
      description: "If the person's change words were not a yes, reason nothing was done",
    },
  },
  async run({ input: { question: uri, result, revised, decline }, resources, device, skillDir }) {
    const call = { resources, device, skillDir };
    if (result || decline || revised) {
      const before = await resources.read(uri);
      const working = before && workingIn(before);
      if (!working) throw new Error("Nobody has begun it. Take it first, without --result");
      if (working.pid) throw new Error(`${working.by} on ${working.device} is at it, and not you`);
      if (decline) return resources.update(uri, declineStep(working.id, decline));
      if (revised) {
        const agreed = agreedIn(before);
        const step = storedIn(before)?.step;
        if (!step || !agreed?.change)
          throw new Error("This question has no agreed change to check");
        const parsed = JSON.parse(revised) as unknown;
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
          throw new Error("--revised must be a JSON object");
        const v = parsed as Values;
        const next: RevisedStep = isScript(step) ? { input: v } : (v as RevisedStep);
        const { output } = await applyCheckedRevision(
          before,
          working.id,
          step,
          agreed.change,
          next,
          call,
          new AbortController().signal,
          { runInWords: false },
        );
        console.log(output);
        return;
      }
      return resources.update(uri, finish(working.id, result as string));
    }
    await tidy(uri, call);
    const question = await resources.read(uri);
    if (!question) throw new Error("The question is gone");
    const end = `When you are done: take.ts --question ${question.dir} --result "<what came of it>"`;
    if (question.meta.status === "agreed") {
      const { id, step, change } = await begin(uri, call, false);
      if (change) {
        console.log(describeQuestion(question, await saidIn(question)));
        console.log(
          [
            "",
            `The person pressed “Do it with this change” with: ${change}`,
            `If their words are not a yes, run: take.ts --question ${question.dir} --decline "<reason>"`,
            `Otherwise pass the revised ${isScript(step) ? "step-input" : "{text}"} JSON to: take.ts --question ${question.dir} --revised '<json>'`,
          ].join("\n"),
        );
        return;
      }
      if (isScript(step)) {
        console.log(await runScript(uri, id, step, call));
        console.log("The step was done as it was shown. There is nothing left to do for it.");
        if (question.files.some(({ path }) => path === NEXT)) {
          console.log(
            `What remains after it is in ${question.dir}/${NEXT}. Take the question again for that.`,
          );
        }
        return;
      }
      console.log(describeQuestion(question, await saidIn(question)));
      console.log(
        `\nThe person agreed to this step. Do it once, exactly as it is written, and nothing else.\n${end}`,
      );
      return;
    }
    await claimAnswers(question, call, false);
    console.log(describeQuestion(question, await saidIn(question)));
    if (question.files.some(({ path }) => path === NEXT)) {
      console.log(`\nWhat remains to be done: ${question.dir}/${NEXT}`);
    }
    console.log(
      `\nAn answer is no permission for anything that reaches others, cannot be undone, or costs money. Ask again with a step for that.\n${end}`,
    );
  },
});
