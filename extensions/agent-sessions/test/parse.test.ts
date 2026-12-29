import { expect, test } from "vite-plus/test";
import { parseClaude } from "../src/claude.ts";
import { parseCodex } from "../src/codex.ts";
import { resume, Transcript } from "../src/session.ts";

test("Codex: keeps the conversation and leaves out injected context and tool output", () => {
  const message = (role: string, text: string) => ({
    timestamp: "2026-12-01T10:00:00Z",
    type: "response_item",
    payload: { type: "message", role, content: [{ type: "input_text", text }] },
  });
  const session = parseCodex([
    { timestamp: "2026-12-01T09:00:00Z", type: "session_meta", payload: { cwd: "/work" } },
    message("developer", "system rules"),
    message("user", "# AGENTS.md instructions for /work"),
    message(
      "user",
      "<environment_context>\n<cwd>/work</cwd>\n</environment_context>\n## Fix the `login`",
    ),
    {
      type: "response_item",
      payload: { type: "function_call", name: "shell", arguments: "ls  -l" },
    },
    { type: "response_item", payload: { type: "function_call_output", output: "secret listing" } },
    message("assistant", "Done."),
    message("user", 'Thanks\n\n<some-message kind="agent" id="1"/>'),
  ]);
  expect(session).toMatchObject({ title: "Fix the login", directory: "/work", turns: 3 });
  expect(session.started).toBe("2026-12-01T09:00:00Z");
  expect(session.text).toBe(
    "## User\n\n## Fix the `login`\n\n## Assistant\n\n> shell: ls -l\n\nDone.\n\n## User\n\nThanks",
  );
});

test("Claude Code: skips side conversations and hidden messages, prefers the given title", () => {
  const record = (type: string, content: unknown, extra: object = {}) => ({
    type,
    cwd: "/work",
    timestamp: "2026-12-01T10:00:00Z",
    message: { role: type, content, model: "claude-x" },
    ...extra,
  });
  const later = (attachment: object) => ({
    type: "attachment",
    attachment: { type: "queued_command", commandMode: "prompt", ...attachment },
  });
  const session = parseClaude([
    record("user", "hidden", { isMeta: true }),
    record("user", "<system-reminder>rules</system-reminder>Plan the trip"),
    record("assistant", [
      { type: "thinking", thinking: "hmm" },
      { type: "text", text: "Sure." },
      { type: "tool_use", name: "Read", input: { file: "a.md" } },
    ]),
    record("user", [{ type: "tool_result", content: "file text" }]),
    record("assistant", "side", { isSidechain: true }),
    // What the user wrote meanwhile, and what others wrote.
    later({ prompt: [{ type: "text", text: "By train" }] }),
    later({ prompt: "Done", commandMode: "task-notification" }),
    later({ prompt: "Hello", origin: { kind: "peer" }, isMeta: true }),
    { type: "custom-title", customTitle: "Trip" },
  ]);
  expect(session).toMatchObject({ title: "Trip", model: "claude-x", turns: 3 });
  expect(session.text).toBe(
    '## User\n\nPlan the trip\n\n## Assistant\n\nSure.\n\n> Read: {"file":"a.md"}\n\n## User\n\nBy train',
  );
});

test("only the envelope of a message is left out, not the words before it", () => {
  const transcript = new Transcript();
  transcript.say("User", "Use a <b-message> here, and <x-message/> there");
  transcript.say("User", `Then this${" ".repeat(50_000)}<some-message id="1" />`);
  expect(transcript.finish().text).toBe(
    "## User\n\nUse a <b-message> here, and <x-message/> there\n\nThen this",
  );
});

test("no character is cut in half", () => {
  const transcript = new Transcript();
  transcript.tool("Bash", `${"x".repeat(299)}😀`);
  expect(transcript.finish().text.isWellFormed()).toBe(true);
});

test("a conversation whose beginning is gone goes on from what was stored", () => {
  const long = Array.from({ length: 200 }, (_, i) => `word${i}`).join(" ");
  const stored = `## User\n\nOne\n\n## Assistant\n\nTwo\n\n${long}`;
  expect(resume("", "## User\n\nOne")).toBe("## User\n\nOne");
  expect(resume(stored, "")).toBe(stored);
  // What is left can begin within the words of one side.
  const now = `## Assistant\n\n${long}\n\n## User\n\nThree`;
  expect(resume(stored, now)).toBe(`${stored}\n\n## User\n\nThree`);
  const more = "## User\n\nThree";
  const once = resume(stored, more);
  expect(once).toBe(`${stored}\n\n${more}`);
  // What was short when it was stored has grown.
  const grown = `${more}\n\n## Assistant\n\n${"four ".repeat(200)}`;
  expect(resume(once, grown)).toBe(`${stored}\n\n${grown}`);
  // The file of a resource ends with a new line.
  expect(resume(`${once}\n`, more)).toBe(once);
  // The same words further up are not where the two meet.
  const often = `## User\n\nGo on\n\n## Assistant\n\nGo on, he said. ${long}`;
  expect(resume(often, "## User\n\nGo on")).toBe(`${often}\n\n## User\n\nGo on`);
  const agreed = "## User\n\nWell?\n\n## Assistant\n\nOk";
  const other = "## User\n\nOk\n\n## Assistant\n\nDone";
  expect(resume(agreed, other)).toBe(`${agreed}\n\n${other}`);
  // It must not be slow when an agent does the same thousands of times.
  const same = Array.from({ length: 50_000 }, () => "> Read: x").join("\n\n");
  const started = performance.now();
  resume(`## Assistant\n\n${same}\n\nEnd`, `## Assistant\n\n${same}\n\nOther`);
  expect(performance.now() - started).toBeLessThan(2000);
  const twice = "## User\n\nOk\n\nOk";
  expect(resume(twice, "## User\n\nOk\n\nOk\n\nMore")).toBe(`${twice}\n\nMore`);
});
