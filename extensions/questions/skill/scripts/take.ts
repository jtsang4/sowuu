import { defineScript } from "@sowuu/sdk/script";
import { saidIn } from "../../src/answers.ts";
import { finish, takeAnswers, workingIn } from "../../src/changes.ts";
import { describeQuestion } from "../../src/describe.ts";
import { isScript, NEXT } from "../../src/question.ts";
import { begin, runScript, tidy, workId } from "../../src/step.ts";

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
  },
  async run({ input: { question: uri, result }, resources, device, skillDir }) {
    const call = { resources, device, skillDir };
    const before = await resources.read(uri);
    if (result) {
      const working = before && workingIn(before);
      if (!working) throw new Error("Nobody has begun it. Take it first, without --result");
      if (working.pid) throw new Error(`${working.by} on ${working.device} is at it, and not you`);
      return resources.update(uri, finish(working.id, result));
    }
    await tidy(uri, call);
    const question = await resources.read(uri);
    if (!question) throw new Error("The question is gone");
    const end = `When you are done: take.ts --question ${question.dir} --result "<what came of it>"`;
    if (question.meta.status === "agreed") {
      const begun = await begin(uri, call, false);
      if (isScript(begun.agreed.step)) {
        console.log(await runScript(uri, begun, call));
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
    await resources.update(uri, takeAnswers({ id: workId(), device: device.slug }));
    console.log(describeQuestion(question, await saidIn(question)));
    if (question.files.some(({ path }) => path === NEXT)) {
      console.log(`\nWhat remains to be done: ${question.dir}/${NEXT}`);
    }
    console.log(
      `\nAn answer is no permission for anything that reaches others, cannot be undone, or costs money. Ask again with a step for that.\n${end}`,
    );
  },
});
