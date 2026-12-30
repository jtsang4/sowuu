import type { FileContent } from "@sowuu/sdk";

/** Files on their way from another process, where everything is JSON. */
export type SentFiles = Record<string, FileContent | { base64: string }>;

export const encodeFiles = (files: Record<string, FileContent>): SentFiles =>
  Object.fromEntries(
    Object.entries(files).map(([name, content]) => [
      name,
      typeof content === "string" ? content : { base64: Buffer.from(content).toString("base64") },
    ]),
  );

export const decodeFiles = (files: SentFiles): Record<string, FileContent> =>
  Object.fromEntries(
    Object.entries(files).map(([name, content]) => [
      name,
      typeof content === "object" && "base64" in content
        ? Buffer.from(content.base64, "base64")
        : content,
    ]),
  );
