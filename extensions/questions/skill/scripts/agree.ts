import { defineScript } from "@sowuu/sdk/script";
import { agree, agreedIn, troubleIn } from "../../src/changes.ts";
import { describeStep } from "../../src/describe.ts";
import { askedIn } from "../../src/question.ts";

export default defineScript({
  description:
    "Passes on that the person agreed to the step of a question. Without --shown, it only prints what they would agree to.",
  input: {
    question: {
      type: "resource",
      of: "question",
      required: true,
      description: "Path of the question",
    },
    shown: {
      type: "string",
      description:
        "The code that this script prints with the step, so that nothing else can be agreed to",
    },
    said: { type: "text", description: "The words with which they agreed" },
    change: {
      type: "text",
      description: "Changes the person asked for when agreeing (“Do it with this change”)",
    },
  },
  async run({ input: { question: uri, shown, said, change }, resources }) {
    if (shown) return resources.update(uri, agree, { shown, said, change });
    const question = await resources.read(uri);
    const asked = question && askedIn(question);
    if (!question || !asked?.step) throw new Error("There is nothing to agree to. Use answer.ts");
    if (agreedIn(question)) throw new Error("Somebody has agreed already");
    console.log(
      [
        ...(troubleIn(question)?.kind === "unknown"
          ? ["This may already have happened. Check the outcome before agreeing again.", ""]
          : []),
        question.title,
        ...(question.body.trim() ? [question.body.trim()] : []),
        ...(question.meta.until ? [`Answer by ${question.meta.until as string}`] : []),
        "",
        describeStep(asked.step),
        "",
        "Show the person all of this, word for word. Only if they say that it should be done",
        `exactly like that, run this again with --shown ${question.revision} --said "<their words>".`,
        "If they say anything else, also “yes, but …”, pass it on with answer.ts.",
      ].join("\n"),
    );
  },
});
