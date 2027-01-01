import { defineTypes } from "@sowuu/sdk";
import { agree, answer, withdraw } from "./changes.ts";
import { GO_ON } from "./go-on.ts";

export default defineTypes((ctx) => {
  ctx.type({
    id: "question",
    title: "Question",
    plural: "Questions",
    filters: ["date", "status"],
    date: { field: "until" },
    overview: [
      { status: ["open", "agreed", "doing", "blocked"] },
      { status: ["answered"], hasNext: [true] },
    ],
    inProgress: { when: { status: ["doing"] }, until: "workingUntil", source: GO_ON },
    actions: {
      agree: {
        title: "Do it",
        description: "Exactly what is shown, once",
        ...agree,
        // The click brings the version that was on the screen; `change` is for “Do it with this change”.
        input: { change: agree.input.change },
      },
      answer: {
        title: "Answer",
        description: "In your own words. This is never consent to a step",
        when: { status: ["open", "answered", "agreed", "doing", "done", "blocked"] },
        ...answer,
      },
      withdraw: {
        title: "No longer needed",
        description: "Nobody has to answer, and nothing is done",
        ...withdraw,
      },
    },
  });
});
