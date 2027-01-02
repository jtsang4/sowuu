import { defineScript } from "@sowuu/sdk/script";
import { answer } from "../../src/changes.ts";

export default defineScript({
  description:
    "Passes on what the person said about a question, in their own words. It is never consent to a step: for that, there is agree.ts.",
  input: {
    question: {
      type: "resource",
      of: "question",
      required: true,
      description: "Path of the question",
    },
    text: { type: "text", required: true, description: "The words of the person, complete" },
  },
  run: ({ input: { question, text }, resources }) => resources.update(question, answer, { text }),
});
