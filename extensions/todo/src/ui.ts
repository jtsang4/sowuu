import { defineUi } from "@sowuu/sdk/ui";
import { addTranslations, fromSvelte } from "@sowuu/ui";
import Board from "./Board.svelte";

addTranslations({
  zh: {
    "Add a task": "添加任务",
    All: "全部",
    Done: "已完成",
    "Drag tasks here": "把任务拖到这里",
    "In progress": "进行中",
    "Mark as done": "标记为完成",
    Open: "待办",
    Project: "项目",
    "Show {n} more": "再显示 {n} 个",
  },
});

export default defineUi((ctx) => {
  ctx.page({ id: "board", title: "Tasks", mount: fromSvelte(Board) });
});
