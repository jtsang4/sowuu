import * as fs from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { createZstdDecompress, zstdCompress, zstdDecompress } from "node:zlib";
import { createReadStream } from "node:fs";

const compress = promisify(zstdCompress);
const decompress = promisify(zstdDecompress);

export interface Piece {
  file: string;
  /** Path below the directory of the agent, with `/` between its parts. */
  name: string;
  size: number;
  time: number;
}

/** All files below the directories. One that does not exist has none. */
export async function piecesIn(directories: string[]): Promise<Piece[]> {
  const pieces: Piece[] = [];
  for (const directory of directories) {
    const entries = await fs
      .readdir(directory, { recursive: true, withFileTypes: true })
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return [];
        throw error;
      });
    for (const entry of entries) {
      if (entry.isDirectory()) continue;
      const file = join(entry.parentPath, entry.name);
      const stat = await fs.stat(file).catch(() => null);
      if (!stat?.isFile()) continue;
      const name = relative(directory, file).split(sep).join("/");
      pieces.push({ file, name, size: stat.size, time: stat.mtimeMs });
    }
  }
  return pieces;
}

const isPacked = (file: string) => file.endsWith(".zst");

/** The records of a transcript. Read line by line, because all of them can be too long for one string. */
export async function recordsOf(file: string): Promise<Iterable<unknown>> {
  const raw = await fs.readFile(file);
  return parseLines(isPacked(file) ? await decompress(raw) : raw);
}

function* parseLines(content: Buffer): Generator<unknown> {
  for (let from = 0; from < content.length;) {
    const end = content.indexOf(10, from);
    const line = content.toString("utf8", from, end < 0 ? undefined : end);
    from = end < 0 ? content.length : end + 1;
    if (!line.trim()) continue;
    try {
      yield JSON.parse(line) as unknown;
    } catch {
      // The last line of a session that is still being written.
    }
  }
}

/** The first record, without reading the rest. Null if it is not complete yet. */
export async function firstRecord(file: string): Promise<unknown> {
  const source = createReadStream(file);
  const content = isPacked(file) ? source.pipe(createZstdDecompress()) : source;
  source.on("error", (error) => content.destroy(error));
  const chunks: Buffer[] = [];
  try {
    for await (const chunk of content as AsyncIterable<Buffer>) {
      chunks.push(chunk);
      if (chunk.includes(10)) break;
    }
    const [record] = parseLines(Buffer.concat(chunks));
    return record ?? null;
  } catch {
    return null;
  } finally {
    source.destroy();
  }
}

/** The unchanged file, compressed. Null if it has disappeared meanwhile. */
export async function original(file: string): Promise<Uint8Array | null> {
  const raw = await fs.readFile(file).catch(() => null);
  return raw && (isPacked(file) ? raw : compress(raw));
}
