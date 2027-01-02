import type { Demo } from "./demo.ts";

const MILL = "personal/archive/mill";
export const MILL_URI = `sowuu://${MILL}`;

/** One resource with a directory full of cards, in several versions. The last one spoils a card. */
export async function writeFolder(demo: Demo, device: string, zh: boolean) {
  const write = (file: string, text: string | Uint8Array) =>
    demo.write(device, `${MILL}/${file}`, text);
  /** Makes a version of what is there now. */
  const keep = () => demo.cli(device, "history", MILL_URI);
  const cards = zh ? "卡片" : "Cards";
  const gate = zh ? "17 闸门" : "17 Gate";
  const race = zh ? "18 引水渠" : "18 Race";
  const gateFile = `${cards}/${gate}.md`;

  write(
    "index.md",
    zh
      ? `# 溪边的水磨\n\n修复水磨的全部记录，每张卡片写一个部件。\n\n- 先看[[17 闸门]]，它决定水量\n- 水从[引水渠](卡片/18%20引水渠.md)来\n- 图纸：[[水轮.svg|水轮]]，报价：[木工](信件/报价.pdf)\n- [[磨石]]还没有写\n- [[笔记]]有两份\n`
      : `# The mill by the brook\n\nEverything about its repair, one card for each part.\n\n- Begin with the [[17 Gate]], it decides how much water comes\n- The water comes through the [race](Cards/18%20Race.md)\n- Drawing: [[wheel.svg|the wheel]], offer: [the carpenter](Letters/offer.pdf)\n- Nobody has written about the [[millstone]]\n- There are two files of [[remarks]]\n`,
  );
  const before = zh
    ? `---\n部件: 闸门\n状态: 已修\n---\n\n# 17 闸门\n\n橡木做的闸门，宽 84 厘米，用一根铁杆提起。\n\n## 尺寸\n\n| 部分 | 厘米 |\n| --- | --- |\n| 门板 | 84 × 60 |\n| 铁杆 | 142 |\n\n## 怎么开\n\n先清掉树叶，再慢慢提，每次一个孔。水从[[18 引水渠]]来，提得太快会冲坏渠底。\n\n参见[水轮图](../图纸/水轮.svg)。\n`
    : `---\npart: gate\nstate: repaired\n---\n\n# 17 Gate\n\nA gate of oak, 84 cm wide, lifted with an iron rod.\n\n## Size\n\n| Part | cm |\n| --- | --- |\n| Board | 84 × 60 |\n| Rod | 142 |\n\n## How to open it\n\nClear the leaves first, then lift it slowly, one hole at a time. The water comes from [[18 Race]], and its bed washes out when the gate opens too fast.\n\nSee the [drawing of the wheel](../Drawings/wheel.svg).\n`;
  write(gateFile, before.replace("142", "140"));
  write(
    `${cards}/${race}.md`,
    zh
      ? "# 18 引水渠\n\n长 31 米，底上铺石板。\n\n水到[[17 闸门]]为止。\n"
      : "# 18 Race\n\n31 m long, with slabs on its bed.\n\nIt ends at the [[17 Gate]].\n",
  );
  for (let n = 1; n <= 16; n++) {
    const title = `${String(n).padStart(2, "0")} ${zh ? "横梁" : "Beam"}`;
    write(`${cards}/${title}.md`, `# ${title}\n\n${zh ? "云杉，干燥。" : "Spruce, dry."}\n`);
  }
  write(
    zh ? "图纸/水轮.svg" : "Drawings/wheel.svg",
    `<svg xmlns="http://www.w3.org/2000/svg" width="420" height="260"><g fill="none" stroke="#3d6fd6" stroke-width="3"><circle cx="130" cy="130" r="100"/><circle cx="130" cy="130" r="18"/><path d="M130 30v200M30 130h200M59 59l142 142M201 59L59 201"/><path d="M250 60h150M250 60v16h150"/></g></svg>`,
  );
  write(
    zh ? "信件/报价.pdf" : "Letters/offer.pdf",
    Buffer.from(`%PDF-1.4\n%\u00e2\u00e3\n${"0".repeat(182_000)}\n%%EOF\n`, "latin1"),
  );
  write(
    zh ? "信件/笔记.md" : "Letters/remarks.md",
    zh ? "木工周二来。\n" : "The carpenter comes on Tuesday.\n",
  );
  write(zh ? "图纸/笔记.md" : "Drawings/remarks.md", zh ? "比例 1:20。\n" : "The scale is 1:20.\n");
  write(zh ? "水位.csv" : "levels.csv", "day,cm\n2026-03-01,41\n2026-03-02,44\n");
  await keep();
  write(gateFile, before);
  await keep();
  write(
    `${cards}/${race}.md`,
    demo.read(device, `${MILL}/${cards}/${race}.md`).replace("31", "32"),
  );
  write(zh ? "水位.csv" : "levels.csv", "day,cm\n2026-03-01,41\n2026-03-02,44\n2026-03-03,39\n");
  await keep();
  // A program that rewrites cards takes most of this one away.
  write(gateFile, zh ? "# 17 闸门\n\n橡木做的闸门。\n" : "# 17 Gate\n\nA gate of oak.\n");
  const last = `${cards}/01 ${zh ? "横梁" : "Beam"}.md`;
  write(last, `${demo.read(device, `${MILL}/${last}`)}\n${zh ? "已检查。" : "Checked."}\n`);
  await keep();
  return { dir: MILL, gate: gateFile, race: `${cards}/${race}.md`, gateName: gate, before };
}
