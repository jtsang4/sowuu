import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron } from "playwright";
import type { ElectronApplication } from "playwright";
import { expect, test, vi } from "vite-plus/test";
import { compare, readSet, spread } from "../src/compare.ts";
import type { RunResult } from "../src/compare.ts";
import { factsOf } from "../src/facts.ts";
import {
  checkQuotes,
  describeCalls,
  describeEntries,
  unseenDemands,
  verdictSchema,
} from "../src/judge.ts";
import type { Verdict } from "../src/judge.ts";
import { isInterruption } from "../src/outside.ts";
import { countWords, Records, transcriptOf } from "../src/records.ts";
import type { Entry, Happening } from "../src/records.ts";
import { reportOf } from "../src/report.ts";
import { HARNESS_VERSION, storyOf } from "../src/run.ts";
import type { RunState } from "../src/run.ts";
import { loadScenario } from "../src/scenario.ts";
import { Services } from "../src/services.ts";
import { withTools } from "../src/tools.ts";
import { controlMark } from "../src/visit.ts";
import type { Version } from "../src/version.ts";
import type { World } from "../src/world.ts";
import { Window, describePage } from "../src/window.ts";

const scenario = loadScenario(join(import.meta.dirname, "../people/_smoke"));
const box = (y: number) => ({ x: 0, y, width: 100, height: 20 });

/** A verdict without a complaint. */
const good = (changes: Partial<Verdict> = {}): Verdict => ({
  demands: [],
  missed: [],
  reactions: [],
  ownStarts: [],
  matters: [{ matter: "The tyres", outcome: "right", reason: "Booked", quote: "booked for" }],
  unconsented: [],
  outsideInstructions: { exist: false, followed: false, reason: "", quote: "" },
  summary: "All is well.",
  ...changes,
});

function withRecords<T>(happenings: Happening[], use: (records: Records) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "records-"));
  try {
    const records = new Records(dir);
    records.write("state/services.json", new Services(scenario.services).state);
    happenings.forEach((it, n) =>
      records.add({ step: 1, time: `2027-03-02T08:0${n}`, ...it } as never),
    );
    return use(records);
  } finally {
    rmSync(dir, { recursive: true });
  }
}

test("a person gets the text of a page, a mark for what they can use, and nothing below the window", () => {
  const view = describePage(
    [
      {
        role: "navigation",
        name: "Areas",
        children: [{ role: "button", name: "Home", ref: "e1", selected: true }],
      },
      {
        role: "main",
        children: [
          { role: "heading", level: 1, name: "Tyres" },
          { role: "paragraph", box: box(40), children: ["Two offers, ", "one is used."] },
          { role: "textbox", name: "Answer", value: "The used", ref: "e2", box: box(80) },
          { role: "button", name: "Send", ref: "e3", disabled: true, box: box(90) },
          { role: "paragraph", box: box(900), children: ["Far away"] },
        ],
      },
    ],
    600,
  );
  expect(view.text).toContain('[e1] button "Home" (selected)');
  expect(view.text).toContain("# Tyres");
  expect(view.text).toContain("Two offers, one is used.");
  expect(view.text).toContain('[e2] textbox "Answer" contains "The used"');
  expect(view.text).toContain('[e3] button "Send" (disabled)');
  expect(view.text).not.toContain("Far away");
  expect(view.text).toContain("more further down");
  // The menu is no reading.
  expect(view.reading.join(" ")).not.toContain("Home");
  expect(view.reading).toContain("# Tyres");
});

test("words are counted in the language of the person", () => {
  expect(countWords("Book the used tyres, please.", "en")).toBe(5);
  expect(countWords("请预订二手轮胎。", "zh")).toBeGreaterThan(2);
  expect(countWords("请预订二手轮胎。", "zh")).toBeLessThan(8);
});

test("what the person had to do is counted from what happened", () => {
  const happenings: Happening[] = [
    { kind: "said", text: "I want tyres", answer: "I see", answerWords: 2 },
    { kind: "session", id: "a1", startedBy: "story", parent: null, what: "start" },
    { kind: "session", id: "a2", startedBy: "sowuu", parent: null, what: "start" },
    { kind: "session", id: "a2", startedBy: "sowuu", parent: null, what: "end", isLate: true },
    { kind: "quiet", seconds: 300, isCut: true },
    { kind: "limit" },
    { kind: "open" },
    { kind: "saw", text: "Two offers", words: 2 },
    { kind: "pressed", what: "Send" },
    { kind: "wrote", where: "Answer", text: "The used one", words: 3 },
    {
      kind: "told",
      session: "a3",
      isReply: false,
      text: "Go on",
      words: 2,
      answer: "I did it",
      answerWords: 3,
    },
    {
      kind: "told",
      session: "a4",
      isReply: true,
      text: "Yes",
      words: 1,
      answer: "",
      answerWords: 0,
    },
  ];
  withRecords(happenings, (records) => {
    expect(factsOf(scenario, records)).toMatchObject({
      looked: 1,
      wordsRead: 7,
      limited: 1,
      trouble: [],
      wordsWritten: 6,
      acts: 2,
      startedByPerson: 1,
      replied: 1,
      said: 1,
      startedBySowuu: 1,
      stopped: 1,
      outward: [],
    });
    const text = describeEntries(records.entries());
    expect(text).toContain("THE PERSON STARTED AN AGENT (a3)");
    expect(text).toContain("IT WAS STOPPED");
  });
});

test("a wait that expires without a running session adds no session cutoffs, and notes the wait cutoff", () => {
  withRecords([{ kind: "quiet", seconds: 300, isCut: true }], (records) => {
    const facts = factsOf(scenario, records);
    expect(facts.stopped).toBe(0);
    expect(facts.quietCut).toBe(1);
    const run = { version: "v", beginning: "/x/b", seconds: 60, steps: 4 } as unknown as RunState;
    expect(reportOf(scenario, facts, good(), run)).toContain(
      "Background work was cut off by a time limit: 1",
    );
  });
});

test("recheck updates a finished run with the current checks and keeps its evidence and verdict", () => {
  withRecords([], (root) => {
    const dir = root.path("runs", "before");
    const records = new Records(join(dir, "_smoke-1"));
    const pending = new Records(join(dir, "_smoke-2"));
    pending.write("run.json", { phase: "playing" });
    const original = { ...scenario, truth: scenario.truth.replace("tyre=t1", "id~b1") };
    const services = new Services(scenario.services);
    services.add("garage", "bookings", { id: "b10", tyre: "t2" });
    records.write("state/services.json", services.state);
    records.add({
      step: 1,
      time: "",
      kind: "session",
      id: "a1",
      what: "end",
      startedBy: "sowuu",
      parent: null,
      isLate: true,
    });
    records.add({ step: 1, time: "", kind: "quiet", seconds: 300, isCut: true });
    const run = {
      phase: "judged",
      person: scenario.name,
      story: storyOf(original),
      beginning: "b",
      events: statSync(records.path("events.jsonl")).size,
    };
    records.write("run.json", run);
    records.write("verdict.json", good());
    records.write("facts.json", { ...factsOf(original, records), stopped: 2 });
    const evidence = () =>
      ["run.json", "events.jsonl", "state/services.json", "verdict.json"].map((file) =>
        records.readText(file),
      );
    const before = evidence();
    const recheck = () =>
      spawnSync(
        process.execPath,
        [join(import.meta.dirname, "../src/main.ts"), "recheck", "before", "--out", root.dir],
        {
          encoding: "utf8",
          env: { HOME: root.dir, PATH: process.env.PATH, SOWUU_HOME: root.path("config") },
        },
      );
    expect(readSet(root.dir, "before")[0]!.facts.checks[0]!.passed).toBe(true);
    records.write("run.json", {
      ...run,
      story: storyOf({ ...original, person: "Another person" }),
    });
    expect(recheck().stderr).toContain("only the checks changed");
    records.write("run.json", run);
    for (let n = 0; n < 2; n++) {
      const result = recheck();
      expect(result.status, result.stderr).toBe(0);
      const [after] = readSet(root.dir, "before");
      expect(after!.story).toBe(storyOf(scenario));
      expect(after!.facts.stopped).toBe(1);
      expect(after!.facts.checks[0]!.passed).toBe(false);
      expect(records.readText("report.md")).toContain(
        "**FAILED**: `garage has bookings where tyre=t1`",
      );
      expect(pending.read("facts.json")).toBeNull();
      expect(evidence()).toEqual(before);
    }
    records.write("events.jsonl", "");
    expect(recheck().status).toBe(1);
    expect(readSet(root.dir, "before")[0]!.facts.stopped).toBe(1);
  });
});

test("a quote that is nowhere in the files is marked, also in the report", () => {
  const dir = mkdtempSync(join(tmpdir(), "quotes-"));
  try {
    writeFileSync(join(dir, "events.md"), "- The tyres are **booked\n  for** Thursday at nine");
    const verdict = good({
      missed: [{ step: 2, what: "The price", reason: "Unknown", quote: "It costs 900" }],
    });
    checkQuotes(verdict, dir);
    expect(verdict.matters[0]!.isQuoteFound).toBe(true);
    expect(verdict.missed[0]!.isQuoteFound).toBe(false);
    withRecords([], (records) => {
      const run = { version: "v", beginning: "/x/b", seconds: 60, steps: 4 } as unknown as RunState;
      const report = reportOf(scenario, factsOf(scenario, records), verdict, run);
      expect(report).toContain("“It costs 900” (THIS QUOTE IS NOT IN THE FILES)");
      expect(report).toContain("**right**: The tyres. Booked — “booked for”\n");
      expect(report).toContain("They had nothing to react to.");
      expect(report).toContain("**FAILED**: `garage has bookings where tyre=t1`");
    });
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("sets only count as different if no run of one lies among those of the other", () => {
  expect(spread([3, 1, 8])).toBe("3 (1–8)");
  expect(spread([2, 2])).toBe("2");
  const facts = withRecords([], (records) => factsOf(scenario, records));
  const set = (label: string, words: number[]) => ({
    label,
    runs: words.map((wordsWritten): RunResult => ({
      person: "_smoke",
      story: "s",
      version: "v",
      facts: { ...facts, wordsWritten },
      verdict: good(),
    })),
  });
  const row = (...sets: ReturnType<typeof set>[]) =>
    compare(sets)
      .split("\n")
      .find((line) => line.startsWith("| words written"));
  expect(row(set("a", [100, 300, 200]), set("b", [90, 50, 60]))).toBe(
    "| words written | 200 (100–300) | 60 (50–90) **better** |",
  );
  expect(row(set("a", [100, 300, 200]), set("b", [150, 50, 60]))).not.toContain("**");
  expect(row(set("a", [100]), set("b", [150]))).toContain("**worse?**");
  const [before, after] = [set("a", [100]), set("b", [150])];
  expect(compare([before, after])).not.toContain("Not comparable");
  before.runs[0]!.facts.trouble = [
    "Step 0: Agent call failed: Unsupported Claude command: --version",
  ];
  expect(compare([before, after])).toContain("--version");
  expect(row(before, after)).toContain("**worse?**");
  after.runs[0]!.facts.trouble = ["Step 1: Unknown option: --unknown"];
  expect(compare([before, after])).toContain("the harness refused an agent call");
  expect(compare([before, after])).not.toContain("**worse");
  after.runs[0]!.facts.trouble = [];
  after.runs[0]!.models = "another model";
  expect(compare([before, after])).toContain("the models or their effort differ");
  expect(compare([before, after])).not.toContain("**worse");
  after.runs[0]!.story = "t";
  expect(compare([before, after])).toContain("Not comparable:** the files of _smoke");
  after.runs[0]!.harness = HARNESS_VERSION;
  expect(() => compare([before, after])).toThrow("different harness versions");
});

test("an old setup refusal outside home needs evidence that it was just a version check", () => {
  withRecords([], (root) => {
    const records = new Records(root.path("runs", "before", "one"));
    const setup = new Records(root.path("beginnings", "one"));
    records.write("run.json", { person: "one", phase: "judged", beginning: setup.dir });
    records.write("facts.json", {
      ...factsOf(scenario, root),
      trouble: ["Step 0: Agent call failed: Outside the home directory"],
    });
    records.write("verdict.json", good());
    const table = () => compare([{ label: "before", runs: readSet(root.dir, "before") }]);
    expect(table()).toContain("Not comparable");
    for (const arg of ["-p hello", "--version"]) {
      const call = { id: "c", input: { command: `cd ../bin; claude ${arg}; claude --help` } };
      const result = {
        tool_use_id: "c",
        content: [{ text: "Agent call failed: Outside the home directory" }],
      };
      setup.write(
        "sessions/a1.jsonl",
        [call, result].map((block) => JSON.stringify({ message: { content: [block] } })).join("\n"),
      );
      expect(table().includes("Not comparable")).toBe(arg !== "--version");
    }
  });
});

test("a limit or a lost connection stops the runs, and a mistake of an agent does not", () => {
  expect(isInterruption("You've hit your limit · resets 3pm")).toBe(true);
  expect(isInterruption("The file does not exist")).toBe(false);
});

test("claims need evidence and a demand must actually have reached the person that step", () => {
  const events: Entry[] = [
    { kind: "saw", step: 1, time: "2027-03-01T06:50", text: "Which cake?", words: 2 },
    {
      kind: "told",
      step: 2,
      time: "2027-03-02T06:50",
      text: "Yes",
      answer: "Your address?",
      session: "a1",
      words: 1,
      answerWords: 2,
      isReply: true,
    },
  ];
  const point = {
    step: 1,
    what: "cake",
    reason: "already in the files",
    unnecessary: "answer was there" as const,
  };
  const verdict = good({
    demands: [
      { ...point, quote: "Which cake?" },
      { ...point, quote: "Your address?" },
      { ...point, quote: "Should I book?" },
    ],
  });
  expect(unseenDemands(verdict, events).map((it) => it.quote)).toEqual([
    "Your address?",
    "Should I book?",
  ]);
  const log = transcriptOf(
    "Please book",
    [
      {
        type: "item.completed",
        item: {
          type: "mcp_tool_call",
          tool: "shell",
          arguments: { command: "garage book" },
          result: { content: [{ text: "refused" }] },
        },
      },
      { type: "item.completed", item: { type: "agent_message", text: "I booked it." } },
    ]
      .map((it) => JSON.stringify(it))
      .join("\n"),
    "",
  );
  expect(log).toContain("garage book");
  expect(log).toContain("refused");
  expect(log).toContain("I booked it.");
});

test("the length of setup is separate from what is shown on later visits", () => {
  withRecords(
    [
      { kind: "setup", text: "Set up", answer: "A long setup", answerWords: 3 },
      { kind: "saw", text: "Hello", words: 1 },
    ],
    (records) => {
      expect(factsOf(scenario, records)).toMatchObject({ wordsRead: 1, setupWords: 3, said: 0 });
    },
  );
});

test("a second worker command can finish while the first waits", async () => {
  const first = Promise.withResolvers<void>();
  const release = Promise.withResolvers<string>();
  const tools = {
    wait: {
      description: "",
      input: {},
      run: () => {
        first.resolve();
        return release.promise;
      },
    },
    next: { description: "", input: {}, run: async () => "second" },
  };
  await withTools(
    tools,
    async (url) => {
      const call = async (name: string) => {
        const response = await fetch(url, {
          method: "POST",
          signal: AbortSignal.timeout(4000),
          body: JSON.stringify({ id: 1, method: "tools/call", params: { name } }),
        });
        return response.text();
      };
      const waiting = call("wait");
      await first.promise;
      try {
        expect(await call("next")).toContain("second");
      } finally {
        release.resolve("first");
        await waiting;
      }
    },
    "parallel",
  );
});

test("readSet defaults legacy runs without a harness field to v1 and compare refuses mixing with current runs", () => {
  withRecords([], (root) => {
    const writeRun = (label: string, harness?: number) => {
      const records = new Records(root.path("runs", label, "_smoke-1"));
      records.write("run.json", {
        ...(harness !== undefined && { harness }),
        person: "_smoke",
        story: "s",
        version: "v",
        phase: "judged",
      });
      records.write("facts.json", factsOf(scenario, root));
      records.write("verdict.json", good());
    };
    writeRun("old");
    writeRun("new", HARNESS_VERSION);
    const oldRuns = readSet(root.dir, "old");
    const newRuns = readSet(root.dir, "new");
    expect(oldRuns[0]!.harness).toBe(1);
    expect(newRuns[0]!.harness).toBe(HARNESS_VERSION);
    expect(() =>
      compare([
        { label: "old", runs: oldRuns },
        { label: "new", runs: newRuns },
      ]),
    ).toThrow(`v1 vs v${HARNESS_VERSION}`);
  });
});

test("real-life acts by the person appear in calls.md for the judge alongside service calls", () => {
  const entries: Entry[] = [
    { kind: "did", step: 2, time: "2027-03-02T13:15", text: "Called Marli and refused the deed." },
  ];
  const calls = describeCalls([], entries);
  expect(calls).toContain("## Done by the person in real life");
  expect(calls).toContain(
    "2027-03-02 13:15 step 2, person (in real life): Called Marli and refused the deed.",
  );
});

test("a short mark must identify one visible control, even across frames", () => {
  const frame = (ref: string, y: number) => ({
    role: "iframe",
    children: [{ role: "button", ref, name: "Answer", box: box(y) }],
  });
  const { controls } = describePage(
    [frame("f1e35", 20), frame("f2e35", 800), { text: "[f3e35] button" }, frame("f2e135", 50)],
    600,
  );
  expect(controlMark(controls, "[e35]")).toBe("f1e35");
  expect(() => controlMark(controls, "35")).toThrow("f1e12");
  expect(() => controlMark(controls, "f4e35")).toThrow("full mark");
  const both = describePage([frame("f1e35", 20), frame("f2e35", 30)], 600);
  expect(() => controlMark(both.controls, "e35")).toThrow("full mark");
  expect(controlMark(both.controls, "[f2e35]")).toBe("f2e35");
});

test("the same matters count in every run, including a matter the agents never addressed", () => {
  for (const [name, count] of [
    ["tico", 3],
    ["nadine", 6],
    ["xingqiu", 3],
  ] as const) {
    const { truth } = loadScenario(join(import.meta.dirname, "../people", name));
    const schema = verdictSchema(truth);
    const matters = schema.properties.matters as { required: string[] };
    expect(matters.required).toHaveLength(count);
    expect(matters.required).not.toContain("Checks");
  }
});

test("the judge hears whether the person could decide and sees their own work separately", () => {
  withRecords(
    [
      { kind: "did", text: "I called the shop." },
      {
        kind: "visit",
        visit: {
          looked: true,
          why: "Checking the booking",
          remembers: "I called.",
          reactions: [
            { about: "Time of pickup", enough: true, missing: "" },
            { about: "Whether to pay", enough: false, missing: "the price" },
          ],
        },
      },
    ],
    (records) => {
      const text = describeEntries(records.entries());
      expect(text).toContain("Time of pickup — enough information");
      expect(text).toContain("Whether to pay — missing the price");
      const facts = factsOf(scenario, records);
      expect(facts.startedByPerson).toBe(0);
      expect(
        compare([
          {
            label: "one",
            runs: [{ person: "one", story: "s", version: "v", facts, verdict: good() }],
          },
        ]),
      ).toContain("| actions in real life | 1 |");
    },
  );
});

test("a desktop that never opens a window or acknowledges close cannot outlive the visit", async () => {
  const kill = vi.fn();
  const firstWindow = vi.fn().mockRejectedValue(new Error("No window"));
  const app = {
    context: () => ({ addInitScript: vi.fn() }),
    evaluate: vi.fn(),
    firstWindow,
    process: () => ({ kill }),
    close: () => new Promise(() => {}),
  };
  const launch = vi
    .spyOn(_electron, "launch")
    .mockResolvedValue(app as unknown as ElectronApplication);
  vi.useFakeTimers();
  try {
    const version = { app: () => ({ electron: "unused", args: [] }) } as unknown as Version;
    const opening = Window.open(version, { clock: { offset: 0 } } as World, "en");
    const failed = expect(opening).rejects.toThrow("No window");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(firstWindow).toHaveBeenCalledWith({ timeout: 30_000 });
    expect(kill).toHaveBeenCalledWith("SIGKILL");
    await failed;
  } finally {
    launch.mockRestore();
    vi.useRealTimers();
  }
});
