import { defineScript } from "@sowuu/sdk/script";
import { withdraw } from "../../src/changes.ts";

export default defineScript({
  description: "Takes a question back, because nobody has to answer it any more.",
  input: {
    question: {
      type: "resource",
      of: "question",
      required: true,
      description: "Path of the question",
    },
  },
  run: ({ input: { question }, resources }) => resources.update(question, withdraw),
});
