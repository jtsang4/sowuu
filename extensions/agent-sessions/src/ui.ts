import { defineUi } from "@sowuu/sdk/ui";
import { addTranslations, fromSvelte } from "@sowuu/ui";
import Conversation from "./Conversation.svelte";

addTranslations({
  zh: { "{n} steps": "{n} 个步骤", "1 step": "1 个步骤", You: "你", "Your messages": "你的消息" },
});

export default defineUi((ctx) => {
  ctx.viewer({ type: "agent-session", mount: fromSvelte(Conversation) });
});
