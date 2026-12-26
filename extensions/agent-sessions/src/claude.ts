import { isObject, Transcript } from "./session.ts";
import type { Session } from "./session.ts";

/** Text that Claude Code itself puts into the user's messages. */
const INJECTED =
  /<(system-reminder|local-command-caveat|local-command-stdout|command-message|task-notification)>[\s\S]*?<\/\1>/g;

function readable(text: string): string {
  return text
    .replace(INJECTED, "")
    .replace(/<command-name>(.*?)<\/command-name>/g, "$1")
    .replace(/<command-args>([\s\S]*?)<\/command-args>/g, "$1");
}

export function parseClaude(records: Iterable<unknown>): Session {
  const transcript = new Transcript();
  for (const record of records) {
    if (!isObject(record)) continue;
    if (typeof record.customTitle === "string") transcript.title = record.customTitle;
    else if (typeof record.aiTitle === "string") transcript.title ??= record.aiTitle;
    if (record.type !== "user" && record.type !== "assistant") continue;
    if (record.isSidechain || record.isMeta || !isObject(record.message)) continue;
    transcript.at(record.timestamp);
    if (typeof record.cwd === "string") transcript.directory ??= record.cwd;
    const { content, model } = record.message;
    if (typeof model === "string" && !model.startsWith("<")) transcript.model = model;
    const speaker = record.type === "user" ? "User" : "Assistant";
    const blocks = typeof content === "string" ? [{ type: "text", text: content }] : content;
    if (!Array.isArray(blocks)) continue;
    for (const block of blocks) {
      if (!isObject(block)) continue;
      if (block.type === "text" && typeof block.text === "string") {
        transcript.say(speaker, speaker === "User" ? readable(block.text) : block.text);
      } else if (block.type === "tool_use") {
        transcript.tool(String(block.name), block.input);
      }
    }
  }
  return transcript.finish();
}
