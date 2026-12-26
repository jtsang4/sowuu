import { defineUi } from "@sowuu/sdk/ui";
import { addTranslations, fromSvelte } from "@sowuu/ui";
import zh from "../zh.json" with { type: "json" };
import Conversation from "./Conversation.svelte";

addTranslations({ zh });

export default defineUi((ctx) => {
  ctx.viewer({ type: "agent-session", mount: fromSvelte(Conversation) });
});
