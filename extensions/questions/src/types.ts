import { defineTypes } from "@sowuu/sdk";
import { agree, answer, withdraw } from "./changes.ts";

export default defineTypes((ctx) => {
  ctx.type({
    id: "question",
    title: "Question",
    plural: "Questions",
    filters: ["date", "status"],
    overview: { status: ["open"] },
    actions: {
      agree: {
        title: "Do it",
        description: "Exactly what is shown, once",
        ...agree,
        // The app shows all of it beside the button, and the action looks whether it is still the same.
        input: undefined,
      },
      answer: {
        title: "Answer",
        description: "In your own words. This is never consent to a step",
        when: { status: ["open", "answered", "agreed", "doing", "done"] },
        ...answer,
      },
      withdraw: { title: "Put away", description: "Nobody has to answer any more", ...withdraw },
    },
  });
});
