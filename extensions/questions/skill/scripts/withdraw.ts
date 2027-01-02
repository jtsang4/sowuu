import { defineScript } from "@sowuu/sdk/script";
import { takeBack } from "../../src/changes.ts";

export default defineScript({
  description: "Takes a question back, because nobody has to answer it any more.",
  input: {
    question: {
      type: "resource",
      of: "question",
      required: true,
      description: "Path of the question",
    },
    because: {
      type: "text",
      required: true,
      description:
        "What settled it and where that stands, in one sentence for the person, who may have seen the question",
    },
  },
  run: ({ input: { question, because }, resources }) =>
    resources.update(question, takeBack(because)),
});
