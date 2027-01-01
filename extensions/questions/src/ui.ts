import { defineUi } from "@sowuu/sdk/ui";
import { addTranslations, fromSvelte } from "@sowuu/ui";
import zh from "../zh.json" with { type: "json" };
import Question from "./Question.svelte";

addTranslations({ zh });

export default defineUi((ctx) => {
  ctx.viewer({
    type: "question",
    mount: fromSvelte(Question),
    fields: ["status", "consent", "about", "workingUntil"],
    actions: ["agree"],
    source: { id: "go-on", when: { status: ["agreed", "answered"] }, device: "device" },
  });
});
