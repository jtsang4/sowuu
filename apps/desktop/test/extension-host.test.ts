import * as fs from "node:fs";
import { join } from "node:path";
import { afterAll, expect, test } from "vite-plus/test";
import { Demo } from "./demo.ts";

const demo = new Demo();
afterAll(() => demo.close());

test("host.list omits items that are gone at their source unless includeGone is set", async () => {
  const dir = join(demo.dir, "shop");
  const data = join(demo.dir, "items.json");
  fs.mkdirSync(dir);
  fs.writeFileSync(
    data,
    JSON.stringify({
      items: [
        { id: "one", title: "Live Job", amount: 40 },
        { id: "two", title: "Deleted Job", amount: 65 },
      ],
    }),
  );
  fs.writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      name: "shop",
      sowuu: {
        title: "Shop",
        api: 1,
        types: "types.ts",
        collector: "collector.ts",
        ui: "ui.ts",
        owns: ["job"],
      },
    }),
  );
  fs.writeFileSync(
    join(dir, "types.ts"),
    `import { defineTypes } from "@sowuu/sdk";
export default defineTypes((ctx) => {
  ctx.type({ id: "job", title: "Job", plural: "Jobs" });
});`,
  );
  fs.writeFileSync(
    join(dir, "collector.ts"),
    `import * as fs from "node:fs";
import { defineCollector } from "@sowuu/sdk";
export default defineCollector((ctx) => {
  ctx.source({
    id: "jobs",
    title: "Jobs",
    interval: 3600,
    relation: "own",
    writes: "job",
    params: { file: { type: "string", required: true } },
    async changes({ params, cursor }) {
      const seen = new Set(Array.isArray(cursor) ? cursor.map(String) : []);
      const rows = JSON.parse(fs.readFileSync(String(params.file), "utf8")).items;
      const current = rows.map((r) => r.id);
      const deleted = [...seen].filter((id) => !current.includes(id));
      return { items: rows.map((r) => ({ id: r.id, version: JSON.stringify(r) })), deleted, cursor: current };
    },
    async fetch({ id, params }) {
      const row = JSON.parse(fs.readFileSync(String(params.file), "utf8")).items.find((r) => r.id === id);
      return { title: row.title, meta: { amount: row.amount }, body: row.title };
    },
  });
});`,
  );
  fs.writeFileSync(
    join(dir, "ui.ts"),
    `import { defineUi } from "@sowuu/sdk/ui";
export default defineUi((ctx) => {
  ctx.page({
    id: "summary",
    title: "Summary",
    mount(target, { host }) {
      let stopped = false;
      const render = async () => {
        const live = await host.list("job");
        const all = await host.list("job", { includeGone: true });
        if (stopped) return;
        const liveSum = live.reduce((sum, item) => sum + Number(item.meta.amount ?? 0), 0);
        const allSum = all.reduce((sum, item) => sum + Number(item.meta.amount ?? 0), 0);
        target.textContent = \`LIVE:\${live.map((i) => i.title).join(",")}|SUM:\${liveSum}|ALL:\${all.length}|ALLSUM:\${allSum}\`;
      };
      void render();
      const stop = host.onChange("job", () => void render());
      return {
        destroy() {
          stopped = true;
          stop();
        },
      };
    },
  });
});`,
  );

  const shotFile = join(dir, "summary.png");
  try {
    const added = await demo.dev(dir, "auto", "add", "shop/jobs", `file=${data}`);
    const id = /\b([a-z0-9]{8})\b/.exec(added)?.[1];
    expect(id).toBeTruthy();
    await demo.dev(dir, "auto", "run", id!);
    // Remove "two" upstream so Sowuu marks it gone at its source.
    fs.writeFileSync(
      data,
      JSON.stringify({ items: [{ id: "one", title: "Live Job", amount: 40 }] }),
    );
    await demo.dev(dir, "auto", "run", id!);

    const text = await demo.dev(dir, "shot", "summary", shotFile);
    expect(text).toContain("LIVE:Live Job|SUM:40|ALL:2|ALLSUM:105");
  } finally {
    await demo.dev(dir, "daemon", "stop").catch(() => {});
  }
});
