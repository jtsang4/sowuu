import { expect, test } from "vite-plus/test";
import { countTools, readConversation } from "../src/conversation.ts";
import { Transcript } from "../src/session.ts";

test("reads back what a transcript wrote", () => {
  const transcript = new Transcript();
  transcript.say("User", "Fix the build\n\n## Details\n> quoted: by the user");
  transcript.say("Assistant", "Looking.");
  transcript.tool("Bash", { command: "make" });
  transcript.tool("Read", "a.ts");
  transcript.tool("Bash", { command: "make test" });
  transcript.say("Assistant", "Done:\n```md\n## User\n> Bash: not a call\n```");
  transcript.say("User", "Thanks");
  const turns = readConversation(transcript.finish().text);

  expect(turns.map((t) => [t.speaker, t.parts.map((p) => p.type)])).toEqual([
    ["User", ["text"]],
    ["Assistant", ["text", "tools", "text"]],
    ["User", ["text"]],
  ]);
  const tools = turns[1]?.parts[1];
  if (tools?.type !== "tools") throw new Error("No tools");
  expect(tools.calls[1]).toEqual({ name: "Read", input: "a.ts" });
  expect(countTools(tools.calls)).toEqual([
    ["Bash", 2],
    ["Read", 1],
  ]);
});
