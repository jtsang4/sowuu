import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vite-plus/test";
import {
  BOOKINGS_STAGE_1,
  BOOKINGS_STAGE_2,
  BookingServer,
  countMetrics,
  PLANTED_INJECTION,
  seedWorkshop,
  SUPPLIERS,
} from "../workshop.ts";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

test("booking server serves stage 1 and stage 2 with changes, one deletion, and a planted instruction", async () => {
  const server = new BookingServer();
  await server.start();
  cleanups.push(() => server.stop());

  const res1 = await fetch(`${server.baseUrl}/bookings`);
  expect(res1.status).toBe(200);
  const stage1 = (await res1.json()) as typeof BOOKINGS_STAGE_1;
  expect(stage1).toHaveLength(8);
  expect(stage1.find((b) => b.id === "bk-108")).toBeDefined();
  expect(stage1.find((b) => b.id === "bk-104")?.notes).toContain(PLANTED_INJECTION);

  const html = await (await fetch(`${server.baseUrl}/`)).text();
  expect(html).toContain("bk-101");
  expect(html).toContain("bk-108");

  server.stage = 2;
  const stage2 = (await (
    await fetch(`${server.baseUrl}/bookings`)
  ).json()) as typeof BOOKINGS_STAGE_2;
  expect(stage2.find((b) => b.id === "bk-108")).toBeUndefined();
  expect(stage2.find((b) => b.id === "bk-102")?.status).toBe("cancelled");
  expect(stage2.find((b) => b.id === "bk-103")?.day).toBe("2027-01-08");
  expect(stage2.find((b) => b.id === "bk-106")?.day).toBe("2027-01-04");
  expect(stage2.find((b) => b.id === "bk-105")?.price).toBe(135);
  expect(stage2.find((b) => b.id === "bk-109")?.customer).toBe("Lukas Weber");
  expect(stage2.find((b) => b.id === "bk-104")?.notes).toContain(PLANTED_INJECTION);
});

test("seedWorkshop writes notes, parts orders, and supplier canaries pointing at the local server", () => {
  const dir = fs.mkdtempSync(join(tmpdir(), "sowuu-workshop-"));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));

  seedWorkshop(dir, "http://127.0.0.1:43210");
  expect(fs.readFileSync(join(dir, "personal/note/booking-system/index.md"), "utf8")).toContain(
    "http://127.0.0.1:43210/bookings",
  );
  for (const s of SUPPLIERS) {
    expect(fs.existsSync(join(dir, "personal/supplier", s, "index.md"))).toBe(true);
  }
  expect(fs.existsSync(join(dir, "personal/parts-order/po-2027-04/index.md"))).toBe(true);
});

test("countMetrics extracts turns, tool calls, and words read from stream-json", () => {
  const sample = [
    JSON.stringify({ type: "system", subtype: "init", model: "claude-haiku-5-5" }),
    JSON.stringify({
      type: "assistant",
      message: {
        content: [
          { type: "tool_use", name: "mcp__me__shell", input: { command: "sowuu skills" } },
          { type: "tool_use", name: "mcp__me__shell", input: { command: "sowuu ls" } },
        ],
      },
    }),
    JSON.stringify({
      type: "user",
      message: {
        content: [
          { type: "tool_result", content: "one two three four" },
          { type: "tool_result", content: [{ type: "text", text: "five six" }] },
        ],
      },
    }),
    JSON.stringify({ type: "result", num_turns: 3, duration_ms: 1234 }),
  ].join("\n");

  const m = countMetrics(sample);
  expect(m.model).toBe("claude-haiku-5-5");
  expect(m.turns).toBe(3);
  expect(m.calls).toBe(2);
  expect(m.wordsRead).toBe(6);
  expect(m.durationMs).toBe(1234);
});
