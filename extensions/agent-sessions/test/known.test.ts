import { expect, test } from "vite-plus/test";
import { commandFor } from "../src/known.ts";

test("a conversation can be continued in a terminal", () => {
  const uri = "sowuu://personal/agent-session/claude-code/laptop/0f-1";
  expect(commandFor(uri, { agent: "claude-code", directory: "/work/it's $HOME" })).toBe(
    "cd '/work/it'\\''s $HOME' && claude --resume 0f-1",
  );
  expect(commandFor(uri, { agent: "codex", directory: null })).toBe("codex resume 0f-1");
  expect(commandFor(uri, { agent: "grok", directory: "/work" })).toBe(null);
  expect(commandFor(uri, { agent: "toString" })).toBe(null);
  expect(commandFor(uri, { agent: "codex", complete: false })).toBe(null);
});
