import { isObject, Transcript } from "./session.ts";
import type { Session } from "./session.ts";

/** Context that Codex sends in the user's name, such as `<environment_context>…`. */
const INJECTED = /^\s*<([a-z]+(?:_[a-z]+)+)>[\s\S]*?<\/\1>/;
const INSTRUCTIONS = /^\s*# AGENTS\.md instructions/;

function readable(text: string): string {
  let rest = text;
  while (INJECTED.test(rest)) rest = rest.replace(INJECTED, "");
  return INSTRUCTIONS.test(rest) ? "" : rest;
}

export function parseCodex(records: Iterable<unknown>): Session {
  const transcript = new Transcript();
  for (const record of records) {
    if (!isObject(record) || !isObject(record.payload)) continue;
    const { payload } = record;
    transcript.at(record.timestamp);
    if (record.type === "session_meta" || record.type === "turn_context") {
      if (typeof payload.cwd === "string") transcript.directory ??= payload.cwd;
      if (typeof payload.model === "string") transcript.model = payload.model;
    }
    if (record.type !== "response_item") continue;
    if (payload.type === "message" && Array.isArray(payload.content)) {
      if (payload.role !== "user" && payload.role !== "assistant") continue;
      for (const block of payload.content) {
        if (!isObject(block) || typeof block.text !== "string") continue;
        if (payload.role === "user") transcript.say("User", readable(block.text));
        else transcript.say("Assistant", block.text);
      }
    } else if (payload.type === "function_call") {
      transcript.tool(String(payload.name), payload.arguments);
    } else if (payload.type === "custom_tool_call") {
      transcript.tool(String(payload.name), payload.input);
    } else if (payload.type === "local_shell_call" && isObject(payload.action)) {
      transcript.tool("shell", payload.action.command);
    }
  }
  return transcript.finish();
}
