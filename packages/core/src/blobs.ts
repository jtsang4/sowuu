import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { join } from "node:path";
import { OutOfReach } from "./messages.ts";
import type { FileEntry } from "./model.ts";
import { chunksOf } from "./model.ts";
import { randomId } from "./names.ts";

/** Files are stored and sent in pieces, so a growing log only costs its last piece. */
export const CHUNK = 4 * 1024 * 1024;

export function sha256(data: Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}

/** Local content store. A piece is addressed by the hash of its content and verified on every read. */
export class Blobs {
  readonly #dir: string;
  readonly #beforePut: ((hash: string) => void) | null;

  /** A reader leaves damaged pieces for the background process to repair. */
  constructor(dir: string, beforePut: ((hash: string) => void) | null = () => {}) {
    this.#dir = dir;
    this.#beforePut = beforePut;
    if (beforePut) fs.mkdirSync(dir, { recursive: true });
  }

  #path(hash: string): string {
    return join(this.#dir, hash.slice(0, 2), hash);
  }

  has(hash: string): boolean {
    return fs.existsSync(this.#path(hash));
  }

  missing(entry: FileEntry): string[] {
    return chunksOf(entry).filter((hash) => !this.has(hash));
  }

  put(content: Uint8Array): string {
    if (!this.#beforePut) throw new OutOfReach();
    const hash = sha256(content);
    const target = this.#path(hash);
    if (fs.existsSync(target) && fs.statSync(target).size === content.length) return hash;
    fs.mkdirSync(join(this.#dir, hash.slice(0, 2)), { recursive: true });
    const temp = `${target}.${randomId(6)}`;
    this.#beforePut(hash);
    try {
      fs.writeFileSync(temp, content);
      fs.renameSync(temp, target);
    } catch (error) {
      fs.rmSync(temp, { force: true });
      throw error;
    }
    return hash;
  }

  /**
   * Makes sure that pieces survive a power failure, and returns those that do. Flushing each one as it
   * is written would make the first import of a few thousand files take many times longer.
   */
  async flush(hashes: readonly string[]): Promise<string[]> {
    const queue = hashes.values();
    const flushed: string[] = [];
    const worker = async () => {
      for (const hash of queue) {
        try {
          // Windows only flushes what is open for writing.
          const file = await fs.promises.open(this.#path(hash), "r+");
          await file.sync().finally(() => file.close());
          flushed.push(hash);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") flushed.push(hash);
        }
      }
    };
    await Promise.all(Array.from({ length: 8 }, worker));
    return flushed;
  }

  /** Returns null when the piece is missing or damaged. */
  get(hash: string): Buffer | null {
    let content: Buffer;
    try {
      content = fs.readFileSync(this.#path(hash));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    if (sha256(content) === hash) return content;
    if (!this.#beforePut) throw new Error("Part of this content is damaged");
    fs.rmSync(this.#path(hash));
    return null;
  }

  read(entry: FileEntry): Buffer | null {
    const parts: Buffer[] = [];
    for (const hash of chunksOf(entry)) {
      const part = this.get(hash);
      if (!part) return null;
      parts.push(part);
    }
    return Buffer.concat(parts);
  }

  putFile(path: string, content: Uint8Array): FileEntry {
    if (content.length <= CHUNK) return { path, size: content.length, hash: this.put(content) };
    const chunks: string[] = [];
    for (let at = 0; at < content.length; at += CHUNK) {
      chunks.push(this.put(content.subarray(at, at + CHUNK)));
    }
    return { path, size: content.length, hash: sha256(content), chunks };
  }

  /** Reads a file piece by piece, so its size is not limited by memory. */
  importFile(path: string, file: string): FileEntry {
    const fd = fs.openSync(file, "r");
    try {
      const whole = createHash("sha256");
      const chunks: string[] = [];
      const buffer = Buffer.allocUnsafe(CHUNK);
      let size = 0;
      for (;;) {
        let filled = 0;
        while (filled < CHUNK) {
          const read = fs.readSync(fd, buffer, filled, CHUNK - filled, null);
          if (read === 0) break;
          filled += read;
        }
        if (filled === 0 && chunks.length > 0) break;
        const chunk = buffer.subarray(0, filled);
        whole.update(chunk);
        chunks.push(this.put(chunk));
        size += filled;
        if (filled < CHUNK) break;
      }
      const hash = whole.digest("hex");
      return chunks.length === 1 ? { path, size, hash } : { path, size, hash, chunks };
    } finally {
      fs.closeSync(fd);
    }
  }

  /** Throws when a piece is missing, and leaves no partial file behind. */
  exportFile(entry: FileEntry, temp: string): void {
    const [first, ...rest] = chunksOf(entry) as [string, ...string[]];
    if (rest.length === 0 && this.get(first)) {
      // On file systems that can, the copy shares its disk space with the stored piece.
      fs.copyFileSync(this.#path(first), temp, fs.constants.COPYFILE_FICLONE);
      return;
    }
    const fd = fs.openSync(temp, "w");
    try {
      for (const hash of chunksOf(entry)) {
        const chunk = this.get(hash);
        if (!chunk) throw new Error(`Content of ${entry.path} is not on this device`);
        // Unlike `writeSync`, this fails when the disk takes only a part.
        fs.writeFileSync(fd, chunk);
      }
      fs.closeSync(fd);
    } catch (error) {
      fs.closeSync(fd);
      fs.rmSync(temp, { force: true });
      throw error;
    }
  }

  /** Deletes every piece that is not in `keep`. Returns the bytes freed. */
  collect(keep: ReadonlySet<string>): number {
    let freed = 0;
    for (const prefix of fs.readdirSync(this.#dir)) {
      for (const name of fs.readdirSync(join(this.#dir, prefix))) {
        if (keep.has(name)) continue;
        const file = join(this.#dir, prefix, name);
        freed += fs.statSync(file).size;
        fs.rmSync(file);
      }
    }
    return freed;
  }
}
