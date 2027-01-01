import * as fs from "node:fs";
import { basename, extname, join } from "node:path";
import { Unavailable } from "@sowuu/sdk";
import type { ExtractionMethod } from "@sowuu/sdk";
import type { FileEntry } from "../model.ts";
import { CONFLICTS, fold, INDEX, randomId } from "../names.ts";
import { onBattery } from "../power.ts";
import type { Store } from "../store.ts";
import type { Extension } from "./extension.ts";
import type { ExtensionManager } from "./manager.ts";
import type { ExtractorInfo } from "./protocol.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Larger files stay unread. Even a copy of one for the extension would take long. */
const MAX_SIZE = 50 * 1024 * 1024;
const TIMEOUT = 5 * 60_000;
const FAILED = new Set(["timeout", "error"]);
/** Until a look whether the computer has mains power again. */
const POWER = 60_000;
/** A folder with many files is indexed as a whole, so not after each of them. */
const MANY = 100;
const INTERVAL = 15_000;

interface Reader {
  extension: Extension;
  info: ExtractorInfo;
  /** Who reads, in which version, and with what means. Another one reads the file again. */
  key: [extractor: string, version: string];
}
interface Job {
  entry: FileEntry;
  reader: Reader;
  /** The same file can be in several resources. */
  resources: string[];
}

/** Lets extensions read the files that nobody can search otherwise, one at a time, and keeps the text on this device. */
export class Extractors {
  readonly #store: Store;
  readonly #manager: ExtensionManager;
  readonly #temp: string;
  #timer: NodeJS.Timeout | undefined;
  #due = 0;
  #work: Promise<void> | undefined;
  #asked: Promise<unknown> = Promise.resolve();
  #stopped = false;
  #again = false;
  #automatic = new AbortController();
  /** What failed once. The computer may have slept or been too busy, so each gets another chance after all others. */
  readonly #failed = new Set<string>();
  #progress: { done: number; total: number; waiting?: true } | null = null;

  constructor(store: Store, manager: ExtensionManager) {
    this.#store = store;
    this.#manager = manager;
    this.#temp = join(store.home, "reading");
    // Left behind by a crash.
    if (!store.db.readOnly) fs.rmSync(this.#temp, { recursive: true, force: true });
  }

  get busy(): boolean {
    return this.#work !== undefined;
  }

  /** `waiting`: for mains power. */
  get progress() {
    return this.#progress;
  }

  pause(): void {
    this.#automatic.abort();
    this.#progress = null;
  }

  resume(): void {
    this.#automatic = new AbortController();
    this.kick();
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    this.pause();
    clearTimeout(this.#timer);
    await this.#work;
  }

  /** Looks for work soon. Changes in quick succession lead to one look. In a pause it only brings the index up to date. */
  kick(delay = 1500): void {
    if (this.#stopped) return;
    if (this.#work) return void (this.#again = true);
    const due = Date.now() + delay;
    if (this.#timer && this.#due <= due) return;
    clearTimeout(this.#timer);
    this.#due = due;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#again = false;
      this.#work = this.#run(this.#automatic.signal)
        .catch((error: unknown) => console.error("Could not read files", error))
        .finally(() => {
          this.#work = undefined;
          if (this.#again) this.kick();
        });
    }, delay).unref();
  }

  /** How this device reads files, by the end of their name. */
  capabilities(): Record<string, ExtractionMethod[]> {
    return Object.fromEntries(
      [...this.#readers()].flatMap(([end, { info }]) =>
        info.methods.length ? [[end, [...info.methods]]] : [],
      ),
    );
  }

  /** Kinds of non-text files this device can read now, with their endings. */
  readable(): { title: string; extensions: string[] }[] {
    const byExtractor = new Map<string, { title: string; extensions: string[] }>();
    for (const [end, { extension, info }] of this.#readers()) {
      if (!info.methods.length) continue;
      const id = `${extension.id}/${info.id}`;
      const entry = byExtractor.get(id);
      if (entry) entry.extensions.push(end);
      else byExtractor.set(id, { title: info.title, extensions: [end] });
    }
    return [...byExtractor.values()];
  }

  /** Why there is no text of such a file yet. */
  whyUnread(file: string): "waiting" | "unavailable" | "binary" {
    const reader = this.#readers().get(extname(file).toLowerCase());
    return !reader ? "binary" : reader.info.methods.length ? "waiting" : "unavailable";
  }

  /** Reads a file that somebody asks for, unless that was done. What failed before gets another chance. */
  async readNow(entry: FileEntry) {
    const reader = this.#readers().get(extname(entry.path).toLowerCase());
    const before = this.#store.extractedOf(entry.hash);
    const isDone = before?.key === String(reader?.key) && !FAILED.has(before.status);
    if (!reader?.info.methods.length || isDone) return before;
    await (this.#asked = this.#asked.then(() => this.#read(entry, reader, { now: true })));
    this.kick();
    return this.#store.extractedOf(entry.hash);
  }

  #readers(): Map<string, Reader> {
    // One that the user installed comes before a built-in one, which is earlier in the list.
    return new Map(
      this.#manager.ready().flatMap((extension) =>
        extension.contributions.extractors.flatMap((info) => {
          const version = [extension.package.version, info.version ?? "", ...info.methods].join(
            ":",
          );
          const key: Reader["key"] = [`${extension.id}/${info.id}`, version];
          return info.extensions.map((end) => [end, { extension, info, key }] as const);
        }),
      ),
    );
  }

  /** What an extension read goes when it is turned off or removed. */
  #forget(): void {
    const { db } = this.#store;
    const ids = db.all<{ id: string }>(
      "SELECT DISTINCT substr(extractor, 1, instr(extractor, '/') - 1) AS id FROM extracted",
    );
    for (const { id } of ids) {
      if (!["off", "missing"].includes(this.#manager.whyNot(id) ?? "")) continue;
      db.run("DELETE FROM extracted WHERE instr(extractor, ? || '/') = 1", id);
    }
  }

  async #run(signal: AbortSignal): Promise<void> {
    const { db, blobs } = this.#store;
    while ((this.#store.indexing || this.#store.scanning) && !this.#stopped) await sleep(100);
    if (this.#stopped) return;
    this.#forget();
    const readers = this.#readers();
    const done = new Map(
      db
        .all<{ hash: string; extractor: string; version: string }>(
          "SELECT hash, extractor, version FROM extracted",
        )
        .map((row) => [row.hash, String([row.extractor, row.version])]),
    );
    const indexed = this.#store.extractedInIndex();
    const jobs = new Map<string, Job>();
    const outdated = new Set<string>();
    const finished = new Set<string>();
    for (const { path, head } of db.all<{ path: string; head: string }>(
      "SELECT path, head FROM resources WHERE deleted = 0 AND kind != 'system' ORDER BY updated DESC",
    )) {
      for (const entry of this.#store.revision(head)?.files ?? []) {
        const { path: file, hash } = entry;
        // An older Sowuu or a crash can have left the index without the text, or with one that is gone.
        const isIndexed = indexed.get(`${path}/${file}`);
        if (isIndexed !== undefined && isIndexed !== done.has(hash)) outdated.add(path);
        if (
          file === INDEX ||
          fold(file).startsWith("original/") ||
          file.startsWith(`${CONFLICTS}/`)
        )
          continue;
        const reader = readers.get(extname(file).toLowerCase());
        // `ls --unsearched` names a device that can.
        if (!reader?.info.methods.length) continue;
        if (done.get(hash) === String(reader.key)) finished.add(hash);
        else if (jobs.has(hash)) jobs.get(hash)!.resources.push(path);
        else if (!blobs.missing(entry).length) jobs.set(hash, { entry, reader, resources: [path] });
      }
    }
    let since = Date.now();
    const index = async () => {
      for (const path of outdated) {
        if (this.#stopped) return;
        outdated.delete(path);
        this.#store.reindex(path);
        await sleep(0);
      }
      since = Date.now();
    };
    await index();

    // Documents first. Recognising text costs the most, and most pictures have none.
    const onlyPictures = ({ reader }: Job) => !reader.info.methods.includes("text");
    const rank = (job: Job) => +onlyPictures(job) + 2 * +this.#failed.has(job.entry.hash);
    const queue = [...jobs.values()].sort((a, b) => rank(a) - rank(b));
    const total = finished.size + queue.length;
    let count = finished.size;
    for (const job of queue) {
      if (this.#stopped || signal.aborted) break;
      const waiting = onlyPictures(job) && (await onBattery());
      this.#progress = { done: count, total, ...(waiting && { waiting }) };
      if (waiting) {
        // Once this run is over.
        setTimeout(() => this.kick(POWER)).unref();
        break;
      }
      const { hash } = job.entry;
      const isLast = this.#failed.has(hash);
      const isRead = await this.#read(job.entry, job.reader, { signal, isLast });
      if (this.#stopped || signal.aborted) break;
      if (!isRead && !isLast) {
        this.#failed.add(hash);
        queue.push(job);
      } else count++;
      for (const path of job.resources) outdated.add(path);
      const isSmall = job.resources.every((path) => this.#sizeOf(path) <= MANY);
      if (isSmall || Date.now() - since > INTERVAL) await index();
      // Something new comes before the rest of thousands of pictures.
      if (this.#again) break;
    }
    await index();
    if (!this.#progress?.waiting && !this.#again) this.#progress = null;
  }

  #sizeOf(path: string): number {
    return this.#store.head(path)?.files.length ?? 0;
  }

  /** Whether there is a result to keep. `isLast`: then a failure is one. */
  async #read(
    entry: FileEntry,
    { extension, info, key }: Reader,
    {
      signal,
      now = false,
      isLast = now,
    }: { signal?: AbortSignal; now?: boolean; isLast?: boolean },
  ): Promise<boolean> {
    const save = (result: Parameters<Store["saveExtracted"]>[2]) => {
      // It was stopped, replaced or turned off meanwhile.
      if (this.#stopped || signal?.aborted || this.#manager.get(extension.id) !== extension)
        return false;
      this.#store.saveExtracted(entry.hash, key, result);
      return true;
    };
    if (entry.size > MAX_SIZE) return save({ status: "too-large", reason: "More than 50 MB" });
    // The name is for the extension to read, never a part of a path or a command.
    const path = join(this.#temp, randomId(10) + extname(entry.path).toLowerCase());
    try {
      fs.mkdirSync(this.#temp, { recursive: true, mode: 0o700 });
      this.#store.blobs.exportFile(entry, path);
    } catch {
      // The disk is full, or the content has just gone. That says nothing about the file.
      fs.rmSync(path, { force: true });
      return false;
    }
    try {
      const call = { extractor: info.id, path, name: basename(entry.path), size: entry.size };
      return save(await extension.extract(call, { inBackground: !now, signal, timeout: TIMEOUT }));
    } catch (error) {
      const { name, message } = error as Error;
      if (!isLast || error instanceof Unavailable) return false;
      if (name === "TimeoutError") return save({ status: "timeout" });
      return save({ status: "error", reason: message });
    } finally {
      fs.rmSync(path, { force: true });
    }
  }
}
