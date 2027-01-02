import * as fs from "node:fs";
import { join } from "node:path";

/**
 * An extension with a calendar, where appointments are cancelled, and with a scale, which can fail. Returns
 * what `sowuu ext add` takes.
 */
export function writeBees(dir: string, zh = false) {
  const source = join(dir, "bees");
  const [visits, weight] = [join(dir, "visits.json"), join(dir, "weight.txt")];
  const say = (en: string, chinese: string) => (zh ? chinese : en);
  fs.mkdirSync(source);
  const sowuu = {
    title: say("Bees", "养蜂"),
    api: 1,
    collector: "collector.ts",
    owns: ["visit", "hive"],
  };
  fs.writeFileSync(
    join(source, "package.json"),
    JSON.stringify({ name: "bees", version: "1.0.0", type: "module", sowuu }),
  );
  fs.writeFileSync(
    join(source, "collector.ts"),
    `import { readFileSync } from "node:fs";
import { defineCollector } from "@sowuu/sdk";
export default defineCollector((ctx) => {
  const visits = () => JSON.parse(readFileSync(${JSON.stringify(visits)}, "utf8"));
  ctx.source({
    id: "calendar", title: ${JSON.stringify(say("Inspections", "巡检日程"))},
    interval: 3600, relation: "own", writes: "visit",
    async changes({ cursor }) {
      const ids = Object.keys(visits());
      const deleted = (cursor ?? []).filter((id) => !ids.includes(id));
      return { items: ids.map((id) => ({ id, version: "1" })), deleted, cursor: ids };
    },
    async fetch({ id }) { return { title: visits()[id], body: ${JSON.stringify(say("Bring the smoker.", "带上喷烟器。"))} }; },
  });
  ctx.source({
    id: "scale", title: ${JSON.stringify(say("Hive scale", "蜂箱秤"))},
    interval: 3600, relation: "own", writes: "hive",
    params: { about: { type: "resource", of: "note", label: ${JSON.stringify(say("Notes", "笔记"))} } },
    async changes() {
      try {
        return { items: [{ id: "meadow", version: readFileSync(${JSON.stringify(weight)}, "utf8") }] };
      } catch {
        throw new Error(${JSON.stringify(say("The scale did not answer", "蜂箱秤没有响应"))});
      }
    },
    async fetch({ version }) { return { title: ${JSON.stringify(say("Meadow hive", "草地蜂箱"))}, body: version }; },
  });
});`,
  );
  const write = {
    visits: (all: Record<string, string>) => fs.writeFileSync(visits, JSON.stringify(all)),
    /** `null`: the scale fails. */
    weight: (text: string | null) =>
      text === null ? fs.rmSync(weight) : fs.writeFileSync(weight, text),
  };
  const nine = { nine: say("Inspect the hives at 9:00", "9:00 巡检蜂箱") };
  const two = { two: say("Inspect the hives at 14:00", "14:00 巡检蜂箱") };
  write.visits(nine);
  write.weight("41.2 kg");
  return {
    source,
    ...write,
    cancelled: nine.nine,
    replaced: two.two,
    replace: () => write.visits(two),
  };
}
