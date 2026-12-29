import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { createZstdDecompress, zstdCompress, zstdDecompress } from "node:zlib";
import { copyFileSync, createReadStream, existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const compress = promisify(zstdCompress);
const decompress = promisify(zstdDecompress);

export interface Piece {
  file: string;
  /** Path below the directory of the agent, with `/` between its parts. */
  name: string;
  size: number;
  time: number;
  /** What to keep of it, for a file that is not kept as it is. */
  content?: () => Promise<Uint8Array | null>;
  /** What is known about it from elsewhere. A change of that is a change of the conversation. */
  about?: string;
}

/** Copies of the same come in the order in which they were written, so that the newest one wins. */
export const oldestFirst = (pieces: Piece[]) => pieces.toSorted((a, b) => a.time - b.time);

/** One file, or null if there is none. */
export async function pieceOf(file: string, name: string): Promise<Piece | null> {
  const stat = await fs.stat(file).catch(() => null);
  return stat?.isFile() ? { file, name, size: stat.size, time: stat.mtimeMs } : null;
}

/** The names in a directory. One that does not exist has none. */
export const namesIn = (directory: string): Promise<string[]> =>
  fs.readdir(directory).catch(() => []);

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
      const piece = await pieceOf(file, relative(directory, file).split(sep).join("/"));
      if (piece) pieces.push(piece);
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
export async function original({ file, content }: Piece): Promise<Uint8Array | null> {
  const raw = content ? await content() : await fs.readFile(file).catch(() => null);
  return raw && (isPacked(file) ? raw : compress(raw));
}

/** What a path may have, without the space and the type before it. */
const LONGEST = 240;

/**
 * Where the originals of one conversation go. Every system can have files at these places: they are short
 * enough, and none differs from another only by case.
 */
export function placesFor(safeFileName: (name: string) => string): (name: string) => string {
  const taken = new Map<string, { path: string; isFile: boolean }>();
  return (name) => {
    const parts = name
      .replace(/\.zst$/, "")
      .split("/")
      .map(safeFileName);
    const place = `original/${parts.join("/")}.zst`;
    const above = (path: string) =>
      path.split("/").map((_, i, all) => all.slice(0, i + 1).join("/"));
    const isFree = above(place).every((path) => {
      const other = taken.get(path.toLowerCase());
      return !other || (other.path === path && !other.isFile && path !== place);
    });
    const hash = createHash("sha256").update(name).digest("hex").slice(0, 10);
    const chosen =
      isFree && place.length <= LONGEST
        ? place
        : `original/${hash}-${parts.at(-1)!.slice(-100)}.zst`;
    for (const path of above(chosen))
      taken.set(path.toLowerCase(), { path, isFile: path === chosen });
    return chosen;
  };
}

/** A JSON file. Null if there is none, or if it is being written. */
export async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await fs.readFile(file, "utf8")) as unknown;
  } catch {
    return null;
  }
}

/** Reads from the database of another program without changing it. Null if that is not possible now. */
export function query<T>(file: string, read: (database: DatabaseSync) => T): T | null {
  const log = `${file}-wal`;
  let database: DatabaseSync | undefined;
  let copy: string | undefined;
  try {
    // SQLite would create files beside a database that nobody has open. Without a log it does not have to.
    const hasLog = existsSync(log) && statSync(log).size > 0;
    if (hasLog && !existsSync(`${file}-shm`)) {
      // Its program has crashed. The log has changes that are not in the database yet.
      copy = mkdtempSync(join(tmpdir(), "sowuu-"));
      for (const from of [file, log]) copyFileSync(from, join(copy, basename(from)));
    }
    const url = pathToFileURL(copy ? join(copy, basename(file)) : file);
    if (!hasLog) url.searchParams.set("immutable", "1");
    database = new DatabaseSync(url, { readOnly: true });
    return read(database);
  } catch {
    return null;
  } finally {
    database?.close();
    if (copy) rmSync(copy, { recursive: true, force: true });
  }
}
