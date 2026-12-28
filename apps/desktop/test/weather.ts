import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { join } from "node:path";

/** An extension with settings of every scope. Returns what `sowuu ext add` takes. */
export function writeWeather(dir: string, zh = false) {
  const repo = join(dir, "weather");
  fs.mkdirSync(repo);
  const say = (en: string, chinese: string) => (zh ? chinese : en);
  const sowuu = {
    title: say("Weather", "天气"),
    description: say("Keeps the reports of your stations.", "保存气象站的报告。"),
    api: 1,
    collector: "collector.ts",
    ui: "ui.ts",
    owns: ["weather"],
    permissions: { secrets: ["token"] },
    settings: {
      unit: {
        type: "enum",
        label: say("Unit", "单位"),
        description: say("For all temperatures", "用于所有温度"),
        options: ["celsius", "kelvin"],
        default: "celsius",
      },
      station: {
        type: "string",
        label: say("Name of the station", "气象站名称"),
        required: true,
        perDevice: true,
      },
      alerts: {
        type: "boolean",
        label: say("Warn about storms", "风暴预警"),
        required: true,
      },
    },
  };
  const pkg = { name: "weather", version: "1.0.0", type: "module", sowuu };
  fs.writeFileSync(join(repo, "package.json"), JSON.stringify(pkg));
  fs.writeFileSync(
    join(repo, "collector.ts"),
    `import { defineCollector } from "@sowuu/sdk";
export default defineCollector((ctx) => ctx.source({
  id: "reports", title: ${JSON.stringify(say("Reports", "报告"))},
  interval: 3600, relation: "own", writes: "weather",
  params: {
    city: { type: "string", label: ${JSON.stringify(say("City", "城市"))}, default: "oslo" },
    short: { type: "boolean", label: ${JSON.stringify(say("Short reports", "精简报告"))}, default: false },
    antenna: {
      type: "string", label: ${JSON.stringify(say("Antenna", "天线"))}, perDevice: true, default: "built-in",
      description: ${JSON.stringify(say("Where it is connected", "它接在哪里"))},
    },
  },
  async changes({ params }) { return { items: [{ id: String(params.city), version: "1" }] }; },
  async fetch({ id, params }) {
    const [station, unit] = [await ctx.settings.get("station"), await ctx.settings.get("unit")];
    return { title: id, body: [station, unit, await ctx.secrets.get("token"), "short=" + params.short, params.antenna].join(" ") };
  },
}));`,
  );
  fs.writeFileSync(
    join(repo, "ui.ts"),
    `import { defineUi } from "@sowuu/sdk/ui";
export default defineUi((ctx) => ctx.page({
  id: "forecast", title: ${JSON.stringify(say("Forecast", "预报"))},
  mount(target, { host }) {
    void Promise.all([host.settings.get("station"), host.settings.get("unit")])
      .then(([station, unit]) => { target.textContent = station + " in " + unit; });
    return { destroy: () => target.replaceChildren() };
  },
}));`,
  );
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "one");
  return { source: `git:file://${repo}` };
}
