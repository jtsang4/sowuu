/** The bytes of a text that is written in ASCII. Other characters in it stay what they are. */
const unescape = (text: string, escape: RegExp) =>
  Buffer.from(
    Buffer.from(text)
      .toString("latin1")
      .replace(escape, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))),
    "latin1",
  );

/** Returns null for an unknown or wrong charset. The end can be missing, because long files are cut. */
function inCharset(bytes: Buffer, charset = "utf-8"): string | null {
  try {
    return new TextDecoder(charset, { fatal: true }).decode(bytes, { stream: true });
  } catch {
    return null;
  }
}

/**
 * The readable text of a mail. Most programs encode everything that is not English, and wrap lines
 * within words. `isComplete` is false when a part, such as an attached PDF, could not be read.
 * Returns null for a text that is no mail or encodes nothing.
 */
export function mailText(source: string): { text: string; isComplete: boolean } | null {
  if (!/^(?:[\w-]+:|From )/.test(source)) return null;
  const text = source.replaceAll("\r\n", "\n");
  const start = /^(?:[\w-]+:|From ).*\n(?:.+\n)*/.exec(text)?.[0];
  if (!start || !/^(?:MIME-Version|Content-Transfer-Encoding):/im.test(start)) return null;
  const marks = new Set<string>();
  for (const [, quoted, plain] of text.matchAll(/\bboundary=(?:"([^"\n]+)"|([^\s;"]+))/gi))
    for (const end of ["", "--"]) marks.add(`--${quoted ?? plain}${end}`);
  const parts: string[][] = [[]];
  for (const line of text.split("\n")) {
    if (marks.has(line.trimEnd())) parts.push([]);
    else parts.at(-1)!.push(line);
  }

  let isComplete = true;
  const unreadable = (raw: string) => {
    isComplete = false;
    return raw;
  };
  const read = (lines: string[]): string => {
    const at = lines.includes("") ? lines.indexOf("") : lines.length;
    const head = lines
      .slice(0, at)
      .join("\n")
      .replace(/\n[ \t]+/g, " ")
      .replace(/(\?=) +(?==\?)/g, "$1")
      .replace(
        /=\?([^?\s]+)\?([bq])\?([^?\s]*)\?=/gi,
        (raw, charset: string, how, word: string) => {
          const bytes =
            how.toLowerCase() === "b"
              ? Buffer.from(word, "base64")
              : unescape(word.replaceAll("_", " "), /=([\da-f]{2})/gi);
          return inCharset(bytes, charset) ?? unreadable(raw);
        },
      );
    const field = (name: string) => new RegExp(`^${name}:[ \t]*(.*)`, "im").exec(head)?.[1] ?? "";
    const type = field("Content-Type");
    const encoding = field("Content-Transfer-Encoding").trim().toLowerCase();
    const body = lines.slice(at + 1);
    const charset = /\bcharset="?([^"\s;]+)/i.exec(type)?.[1];
    let content = body.join("\n");
    if (/^message\/rfc822/i.test(type)) content = read(body);
    else if (encoding === "base64") {
      // What is no text would only fill the index with letters that nobody looks for.
      const isText = /^(?:text\/|$)/i.test(type);
      content =
        (isText ? inCharset(Buffer.from(content, "base64"), charset) : null) ?? unreadable("");
    } else if (encoding === "quoted-printable") {
      const bytes = unescape(content.replace(/=[ \t]*\n/g, ""), /=([\da-f]{2})/gi);
      content = inCharset(bytes, charset) ?? unreadable(content);
    }
    return `${head}\n\n${content}`;
  };
  return { text: parts.map(read).join("\n"), isComplete };
}
