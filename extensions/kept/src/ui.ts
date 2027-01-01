import { defineUi } from "@sowuu/sdk/ui";
import { addTranslations, fromSvelte } from "@sowuu/ui";
import zh from "../zh.json" with { type: "json" };
import KeptView from "./KeptView.svelte";
import OfferView from "./OfferView.svelte";

addTranslations({ zh });

export default defineUi((ctx) => {
  ctx.viewer({ type: "kept/offers", mount: fromSvelte(OfferView) });
  ctx.viewer({ type: "kept", mount: fromSvelte(KeptView) });
});
