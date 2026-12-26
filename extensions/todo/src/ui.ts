import { defineUi } from "@sowuu/sdk/ui";
import { addTranslations, fromSvelte } from "@sowuu/ui";
import zh from "../zh.json" with { type: "json" };
import Board from "./Board.svelte";

addTranslations({ zh });

export default defineUi((ctx) => {
  ctx.page({ id: "board", title: "Board", mount: fromSvelte(Board) });
});
