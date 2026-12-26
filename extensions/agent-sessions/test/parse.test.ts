import { expect, test } from "vite-plus/test";
import { parseClaude } from "../src/claude.ts";
import { parseCodex } from "../src/codex.ts";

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
    { type: "custom-title", customTitle: "Trip" },
  ]);
  expect(session).toMatchObject({ title: "Trip", model: "claude-x", turns: 2 });
  expect(session.text).toBe(
    '## User\n\nPlan the trip\n\n## Assistant\n\nSure.\n\n> Read: {"file":"a.md"}',
  );
});
