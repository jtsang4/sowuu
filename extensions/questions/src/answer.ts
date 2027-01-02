import { localIso } from "@sowuu/sdk";

/** Each answer is a file of its own, so that those of two devices both stay. */
export const ANSWER = /^answers\/.+\.md$/;
/** What came of it, in the same form. */
export const RESULT = /^results\/.+\.md$/;

export interface Said {
  file: string;
  /** Who passed it on, such as `desktop` for the window of the app. */
  by: string;
  time: string;
  text: string;
}

export function writeAnswer(text: string, by: string): { file: string; content: string } {
  const time = localIso();
  const name = `${time.slice(0, 19).replaceAll(":", "")}-${crypto.randomUUID().slice(0, 4)}`;
  const content = `---\nauthor: ${JSON.stringify(by)}\ntime: ${time}\n---\n${text.trim()}\n`;
  return { file: `answers/${name}.md`, content };
}

/** Somebody can have written the file by hand, so nothing but the text is certain. */
export function readAnswer(file: string, content: string): Said {
  const [, head = "", text = content] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(content) ?? [];
  const field = (name: string) => new RegExp(`^${name}: *"?(.*?)"?$`, "m").exec(head)?.[1] ?? "";
  return { file, by: field("author"), time: field("time"), text: text.trim() };
}

/** Answers and results in the order in which they came. */
export const inOrder = (said: Said[]): Said[] =>
  said.toSorted((a, b) => {
    const [ta, tb] = [Date.parse(a.time), Date.parse(b.time)];
    if (!Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb) return ta - tb;
    return a.time < b.time ? -1 : a.time > b.time ? 1 : 0;
  });
