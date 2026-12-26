/** One side's words, and the tools used between them. */
export type Part = { type: "text"; text: string } | { type: "tools"; calls: ToolCall[] };
export interface ToolCall {
  name: string;
  input: string;
}
export interface Turn {
  speaker: "User" | "Assistant";
  parts: Part[];
}

const CALL = /^> ([\w.:-]+): ?(.*)$/;

/** Reads the text that `Transcript` writes. */
export function readConversation(body: string): Turn[] {
  const turns: Turn[] = [];
  let lines: string[] = [];
  const endText = () => {
    const text = lines.join("\n").trim();
    lines = [];
    if (text) turns.at(-1)?.parts.push({ type: "text", text });
  };
  let fenced = false;
  for (const line of body.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const speaker = /^## (User|Assistant)$/.exec(line)?.[1] as Turn["speaker"] | undefined;
    // Inside a code block it is a quotation.
    if (speaker && !fenced && speaker !== turns.at(-1)?.speaker) {
      endText();
      fenced = false;
      turns.push({ speaker, parts: [] });
      continue;
    }
    const call = fenced || turns.at(-1)?.speaker !== "Assistant" ? null : CALL.exec(line);
    if (!call) {
      lines.push(line);
      continue;
    }
    endText();
    const parts = turns.at(-1)?.parts ?? [];
    let last = parts.at(-1);
    if (last?.type !== "tools") parts.push((last = { type: "tools", calls: [] }));
    last.calls.push({ name: call[1] as string, input: call[2] as string });
  }
  endText();
  return turns.filter((turn) => turn.parts.length > 0);
}

/** `Bash ×5, Read ×2`, most used first. */
export function countTools(calls: ToolCall[]): [name: string, times: number][] {
  const times = new Map<string, number>();
  for (const { name } of calls) times.set(name, (times.get(name) ?? 0) + 1);
  return [...times].sort((a, b) => b[1] - a[1]);
}
