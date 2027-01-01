import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import type { ExtractionMethod } from "@sowuu/sdk";
import type { FileEntry } from "../model.ts";
import { CONFLICTS, fold, INDEX, randomId } from "../names.ts";
import type { Store } from "../store.ts";
import type { Extension } from "./extension.ts";
import type { ExtensionManager } from "./manager.ts";
import type { ExtractorInfo } from "./protocol.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Handler = { ext: Extension; info: ExtractorInfo; key: string; version: string };

/** Runs registered file extractors at low priority and caches results in SQLite on this device. */
export class Extractors {
  readonly #store: Store;
  readonly #manager: ExtensionManager;
  #timer: NodeJS.Timeout | undefined;
  #work: Promise<void> | undefined;
  #stopped = false;
  #again = false;
  #auto = new AbortController();
  #done = 0;
  #total = 0;

  constructor(store: Store, manager: ExtensionManager) {
    this.#store = store;
    this.#manager = manager;
  }

  get busy() {
    return this.#work !== undefined;
  }
  progress() {
    return this.#work && this.#total > 0 ? { done: this.#done, total: this.#total } : null;
  }
  pause() {
    this.#auto.abort();
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }
  resume() {
    this.#auto = new AbortController();
    this.kick(500);
  }
  async stop() {
    this.#stopped = true;
    this.pause();
    await this.#work;
  }

  kick(delay = 1500): void {
    if (this.#stopped || this.#auto.signal.aborted) return;
    if (this.#work) return void (this.#again = true);
    if (this.#timer || !this.#handlers().size) return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#again = false;
      this.#work = this.#run(this.#auto.signal).finally(() => {
        this.#work = undefined;
        this.#done = this.#total = 0;
        if (this.#again && !this.#stopped && !this.#auto.signal.aborted) this.kick(500);
      });
    }, delay).unref();
  }

  capabilities(): Record<string, ExtractionMethod[]> {
    return Object.fromEntries(
      [...this.#handlers()]
        .filter(([, h]) => h.info.methods.length)
        .map(([e, h]) => [e, [...h.info.methods]]),
    );
  }

  /** Extracts one file immediately for `sowuu read <file>`, caching the result. */
  async extractNow(resource: string, entry: FileEntry) {
    const h = this.#handlers().get(extname(entry.path).toLowerCase());
    if (!h) return this.#store.extractedOf(entry.hash);
    const cur = this.#store.db.get<{ k: string }>(
      "SELECT extractor || '@' || version AS k FROM extracted WHERE hash = ?",
      entry.hash,
    );
    if (cur?.k !== `${h.key}@${h.version}`) {
      await this.#one(entry, h);
      this.#store.reindex(resource);
    }
    return this.#store.extractedOf(entry.hash);
  }

  #handlers(): Map<string, Handler> {
    const map = new Map<string, Handler>();
    // Ready lists built-ins before user extensions; reverse so user extensions override built-ins.
    for (const ext of [...this.#manager.ready()].reverse()) {
      for (const info of ext.contributions.extractors) {
        const h: Handler = {
          ext,
          info,
          key: `${ext.id}/${info.id}`,
          version: `${ext.package.version}:${info.version ?? ""}`,
        };
        for (const e of info.extensions) if (!map.has(e)) map.set(e, h);
      }
    }
    return map;
  }

  async #wait(signal: AbortSignal): Promise<boolean> {
    while ((this.#store.indexing || this.#store.scanning) && !this.#stopped && !signal.aborted)
      await sleep(100);
    return !this.#stopped && !signal.aborted;
  }

  async #run(signal: AbortSignal): Promise<void> {
    const handlers = (await this.#wait(signal)) ? this.#handlers() : new Map<string, Handler>();
    if (!handlers.size) return;
    const cached = new Map(
      this.#store.db
        .all<{ hash: string; k: string }>(
          "SELECT hash, extractor || '@' || version AS k FROM extracted",
        )
        .map((r) => [r.hash, r.k]),
    );
    const jobs: { resource: string; entry: FileEntry; handler: Handler }[] = [];
    const seen = new Set<string>();
    let completed = 0;
    for (const { path, head } of this.#store.db.all<{ path: string; head: string }>(
      "SELECT path, head FROM resources WHERE deleted = 0 AND kind != 'system' ORDER BY updated DESC",
    )) {
      for (const entry of this.#store.revision(head)?.files ?? []) {
        const p = entry.path;
        if (p === INDEX || fold(p).startsWith("original/") || p.startsWith(CONFLICTS + "/"))
          continue;
        const handler = handlers.get(extname(p).toLowerCase());
        if (!handler || seen.has(entry.hash)) continue;
        seen.add(entry.hash);
        if (cached.get(entry.hash) === `${handler.key}@${handler.version}`) completed++;
        else if (!this.#store.blobs.missing(entry).length)
          jobs.push({ resource: path, entry, handler });
      }
    }
    if (!jobs.length) return;
    // Exact-text formats before image OCR so PDFs and Office docs are searchable first.
    jobs.sort(
      (a, b) =>
        Number(!a.handler.info.methods.includes("text")) -
        Number(!b.handler.info.methods.includes("text")),
    );
    this.#done = completed;
    this.#total = completed + jobs.length;
    const dirty = new Set<string>();
    let n = 0;
    let at = Date.now();
    const flush = () => {
      for (const r of dirty) if (!this.#stopped) this.#store.reindex(r);
      dirty.clear();
      n = 0;
      at = Date.now();
    };
    try {
      for (const { resource, entry, handler } of jobs) {
        if (!(await this.#wait(signal))) return;
        const status = await this.#one(entry, handler, signal);
        if (this.#stopped || signal.aborted) return;
        this.#done++;
        dirty.add(resource);
        const age = Date.now() - at;
        const small = (this.#store.head(resource)?.files.length ?? 0) <= 100;
        if ((status === "ok" && (small || age >= 3000)) || ++n >= 250 || age >= 15_000) flush();
        if (!this.#stopped && !signal.aborted) await sleep(25);
      }
    } finally {
      if (dirty.size && !this.#stopped) flush();
    }
  }

  async #one(entry: FileEntry, { ext, info, key, version }: Handler, signal?: AbortSignal) {
    if (!info.methods.length) {
      this.#store.saveExtracted(entry.hash, key, version, {
        status: "unavailable",
        reason: "No OCR engine on this device",
      });
      return "unavailable";
    }
    const temp = join(tmpdir(), `sowuu-x-${randomId(10)}${extname(entry.path).toLowerCase()}`);
    try {
      this.#store.blobs.exportFile(entry, temp);
      const res = await ext.extract(
        { extractor: info.id, path: temp, name: basename(entry.path), size: entry.size },
        { timeout: 60_000, signal },
      );
      if (this.#stopped || signal?.aborted) return null;
      this.#store.saveExtracted(entry.hash, key, version, res);
      return res.status;
    } catch (error) {
      if (this.#stopped || signal?.aborted) return null;
      const err = error as Error;
      const status = err.name === "TimeoutError" ? "timeout" : "error";
      this.#store.saveExtracted(entry.hash, key, version, { status, reason: err.message });
      return status;
    } finally {
      fs.rmSync(temp, { force: true });
    }
  }
}
