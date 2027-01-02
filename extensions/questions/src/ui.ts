import { defineUi } from "@sowuu/sdk/ui";
import { addTranslations, fromSvelte } from "@sowuu/ui";
import zh from "../zh.json" with { type: "json" };
import { DECIDED, GO_ON } from "./go-on.ts";
import Question from "./Question.svelte";

addTranslations({ zh });

export default defineUi((ctx) => {
  ctx.viewer({
    type: "question",
    mount: fromSvelte(Question),
    fields: ["status", "consent", "about", "hasNext", "workingUntil", "missing"],
    actions: ["agree", "answer"],
    // Before the person agrees, they see whether anybody would do it.
    source: {
      ...GO_ON,
      when: [...DECIDED, { status: ["open"], consent: ["asked"], missing: [null] }],
    },
  });
});
