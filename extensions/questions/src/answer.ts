/** Each answer is a file of its own, so that those of two devices both stay. */
export const ANSWER = /^answers\/.+\.md$/;

export interface Answer {
  file: string;
  /** Who passed it on, such as `desktop` for the window of the app. */
  by: string;
  time: string;
  text: string;
}

export function writeAnswer(text: string, by: string): { file: string; content: string } {
  const time = new Date().toISOString();
  const name = `${time.slice(0, 19).replaceAll(":", "")}-${crypto.randomUUID().slice(0, 4)}`;
  const content = `---\nauthor: ${JSON.stringify(by)}\ntime: ${time}\n---\n${text.trim()}\n`;
  return { file: `answers/${name}.md`, content };
}

/** Somebody can have written the file by hand, so nothing but the text is certain. */
export function readAnswer(file: string, content: string): Answer {
  const [, head = "", text = content] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(content) ?? [];
  const field = (name: string) => new RegExp(`^${name}: *"?(.*?)"?$`, "m").exec(head)?.[1] ?? "";
  return { file, by: field("author"), time: field("time"), text: text.trim() };
}
