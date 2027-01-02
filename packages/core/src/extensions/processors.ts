import { Unavailable } from "@sowuu/sdk";
import type { ChangedResource, ProcessorOutput, Values } from "@sowuu/sdk";
import { format } from "../document.ts";
import { checkOutputs } from "./answers.ts";
import { INDEX, isResourcePath, isWithin, uriOf } from "../names.ts";
import { timeOf } from "../store.ts";
import type { ResourceRow, Store } from "../store.ts";
import type { Extension } from "./extension.ts";
import type { ExtensionManager } from "./manager.ts";

const SPACE = "personal";
const DELAY = 2000;
const BATCH = 200;
const WINDOW = 600_000;
/** Runs for one resource within a window. */
const MAX_REPEATS = 20;
const MAX_BACKOFF = 3600_000;
/** When a processor with an interval last ran, by `<extension>/<processor>`. */
const RAN = "processorRan:";

/** How one processor is doing since its extension was loaded. */
interface Progress {
  failures: number;
  error: string | null;
  /** This device cannot do it, for example because nobody is logged in. */
  unavailable: boolean;
  retryAt: number;
  since: number;
  repeats: Map<string, number>;
}

/**
 * Runs the processors of extensions. Which revision of a resource each one has seen is stored, so a
 * processor catches up after an error, a restart or its installation.
 */
export class Processors {
  readonly #store: Store;
  readonly #manager: ExtensionManager;
  readonly #progress = new WeakMap<Extension, Map<string, Progress>>();
  #timer: NodeJS.Timeout | undefined;
  #due = 0;
  #work: Promise<void> | undefined;
  #stopped = false;
  #automatic = new AbortController();

  constructor(store: Store, manager: ExtensionManager) {
    this.#store = store;
    this.#manager = manager;
  }

  /** Runs soon. Changes in quick succession lead to one run. */
  kick(delay = DELAY): void {
    const due = Date.now() + delay;
    if (this.#stopped || this.#automatic.signal.aborted || (this.#timer && this.#due <= due))
      return;
    clearTimeout(this.#timer);
    this.#due = due;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      if (this.#work) return this.kick();
      this.#work = this.#runAll(this.#automatic.signal).finally(() => (this.#work = undefined));
    }, delay).unref();
  }

  /** What does not work here, for each processor that failed more than once or cannot run here. */
  troubles(): { extension: string; error: string; unavailable: boolean }[] {
    return this.#manager.ready().flatMap((extension) => {
      const { id } = extension;
      return [...(this.#progress.get(extension)?.values() ?? [])].flatMap(
        ({ error, unavailable, failures }) =>
          error !== null && (unavailable || failures > 1)
            ? [{ extension: id, error, unavailable }]
            : [],
      );
    });
  }

  /** Whether it has ever been given something. */
  hasWorked(extension: Extension, processor: string): boolean {
    const key = `${extension.id}/${processor}`;
    return Boolean(this.#store.db.get("SELECT 1 FROM processed WHERE processor = ? LIMIT 1", key));
  }

  /** Runs the processors of one extension now. Returns the errors by processor. */
  async runNow(extension: Extension): Promise<Map<string, string>> {
    const { processors } = extension.contributions;
    while (this.#work) await this.#work;
    for (const { id } of processors) {
      this.#progressOf(extension, id).retryAt = 0;
      this.#store.db.setKv(`${RAN}${extension.id}/${id}`, undefined);
    }
    this.#work = this.#runAll(undefined, extension).finally(() => (this.#work = undefined));
    await this.#work;
    return new Map(
      processors.flatMap(({ id }) => {
        const { error } = this.#progressOf(extension, id);
        return error === null ? [] : [[id, error] as const];
      }),
    );
  }

  get busy(): boolean {
    return this.#work !== undefined;
  }

  pause(): void {
    this.#automatic.abort();
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  resume(): void {
    this.#automatic = new AbortController();
    this.kick(0);
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    clearTimeout(this.#timer);
    await this.#work;
  }

  /** The extension starts over when it is installed again. */
  forget(extension: string): void {
    this.#store.db.run("DELETE FROM processed WHERE instr(processor, ? || '/') = 1", extension);
    this.#store.db.run("DELETE FROM kv WHERE instr(key, ? || '/') = 1", RAN + extension);
  }

  async #runAll(signal: AbortSignal | undefined, requested?: Extension): Promise<void> {
    for (const extension of requested ? [requested] : this.#manager.ready()) {
      if (!this.#manager.processesHere(extension.id)) continue;
      for (const processor of extension.contributions.processors) {
        if (this.#stopped || signal?.aborted) return;
        const progress = this.#progressOf(extension, processor.id);
        const key = `${extension.id}/${processor.id}`;
        const wait = progress.retryAt - Date.now();
        if (wait > 0) {
          this.kick(wait);
          continue;
        }
        try {
          const wait = this.#untilNext(key, processor.interval);
          let hasMore = await this.#runOnce(extension, processor, progress, wait === 0, signal);
          while (!this.#stopped && !signal?.aborted && hasMore) {
            hasMore = await this.#runOnce(extension, processor, progress, false, signal);
          }
          if (this.#stopped || signal?.aborted) return;
          if (wait === 0) this.#store.db.setKv(RAN + key, Date.now());
          if (processor.interval) this.kick(this.#untilNext(key, processor.interval));
          progress.failures = 0;
          progress.error = null;
          progress.unavailable = false;
        } catch (error) {
          if (this.#stopped || signal?.aborted) return;
          // It was stopped on purpose, and its successor starts with a clean slate.
          if (this.#manager.get(extension.id) !== extension) continue;
          progress.error = (error as Error).message;
          progress.unavailable = error instanceof Unavailable;
          if (progress.failures === 0) {
            this.#store.notice("processor", null, `${key} failed: ${progress.error}`);
          }
          const backoff = Math.min(MAX_BACKOFF, 30_000 * 2 ** progress.failures++);
          progress.retryAt = Date.now() + backoff;
          this.kick(backoff);
        }
      }
    }
  }

  /** Milliseconds until a processor has to run although nothing changed. */
  #untilNext(key: string, interval: number | undefined): number {
    if (!interval) return Infinity;
    const passed = Date.now() - (this.#store.db.kv<number>(RAN + key) ?? 0);
    // A last run in the future means that the clock was wrong then. setTimeout cannot count beyond
    // 24 days.
    if (passed < 0) return 0;
    return Math.min(Math.max(0, Math.max(interval, 10) * 1000 - passed), 24 * 3600_000);
  }

  #progressOf(extension: Extension, processor: string): Progress {
    const all = this.#progress.get(extension) ?? new Map<string, Progress>();
    this.#progress.set(extension, all);
    const progress = all.get(processor) ?? {
      failures: 0,
      error: null,
      unavailable: false,
      retryAt: 0,
      since: Date.now(),
      repeats: new Map(),
    };
    all.set(processor, progress);
    return progress;
  }

  /** Hands over one batch. Returns whether there may be more. */
  async #runOnce(
    extension: Extension,
    { id, watches }: { id: string; watches: readonly string[] },
    progress: Progress,
    isDue: boolean,
    signal: AbortSignal | undefined,
  ): Promise<boolean> {
    const key = `${extension.id}/${id}`;
    const rows = this.#unseen(key, watches);
    if (rows.length === 0 && !isDue) return false;
    const own = (row: ResourceRow) => {
      const rev = this.#store.revision(row.head);
      return rev?.kind === "derived" && rev.origin?.extension === extension.id;
    };
    const changed = rows.filter((row) => !own(row));
    if (changed.length > 0 || isDue) {
      this.#countRepeats(changed, progress);
      const answer = await this.#manager.collect(() =>
        extension.call(
          "collector",
          "process",
          {
            processor: id,
            changed: changed.map(changedResource),
          },
          { signal, automatic: !!signal },
        ),
      );
      const outputs = checkOutputs(answer);
      if (this.#stopped || signal?.aborted) return false;
      // It was removed meanwhile, or its successor does the same with other settings.
      if (this.#manager.get(extension.id) !== extension) throw new Error("It was replaced");
      for (const output of outputs) this.#save(extension, output);
    }
    this.#store.db.transaction(() => {
      for (const { path, head } of rows) {
        this.#store.db.run("INSERT OR REPLACE INTO processed VALUES (?, ?, ?)", key, path, head);
      }
    });
    return rows.length === BATCH;
  }

  #unseen(key: string, watches: readonly string[]): ResourceRow[] {
    return this.#store.db.all<ResourceRow>(
      `SELECT r.* FROM resources r
         LEFT JOIN processed p ON p.processor = ? AND p.path = r.path
       WHERE r.kind != 'system' AND p.revision IS NOT r.head
         AND (r.deleted = 0 OR p.revision IS NOT NULL)
         AND EXISTS (SELECT 1 FROM json_each(?) w
           WHERE instr(substr(r.path, instr(r.path, '/') + 1) || '/', w.value || '/') = 1)
       ORDER BY r.updated LIMIT ?`,
      key,
      JSON.stringify(watches),
      BATCH,
    );
  }

  /** Extensions can trigger each other in a circle, which nobody would notice until the bill. */
  #countRepeats(rows: ResourceRow[], progress: Progress): void {
    if (Date.now() - progress.since > WINDOW) {
      progress.since = Date.now();
      progress.repeats.clear();
    }
    for (const { path } of rows) {
      const count = (progress.repeats.get(path) ?? 0) + 1;
      progress.repeats.set(path, count);
      if (count > MAX_REPEATS) throw new Error(`${uriOf(path)} changes again and again`);
    }
  }

  #save({ id, package: { manifest } }: Extension, output: ProcessorOutput): void {
    const full = `${SPACE}/${output.path}`;
    if (!isResourcePath(full)) {
      throw new Error(
        `It cannot write "${output.path}". Give a collection and a portable folder name.`,
      );
    }
    if (!manifest.owns.some((o) => isWithin(output.path, o))) {
      throw new Error(`It cannot write "${output.path}", because \`owns\` does not contain it`);
    }
    if (output.deleted) {
      if (this.#store.head(full)?.origin?.extension === id) this.#store.delete(full);
      return;
    }
    const { title, meta, body, files } = output;
    this.#store.put(
      full,
      { ...files, [INDEX]: format({ title, ...meta }, body) },
      { kind: "derived", origin: { extension: id } },
    );
  }
}

function changedResource(row: ResourceRow): ChangedResource {
  const meta = JSON.parse(row.meta) as Values;
  return {
    uri: uriOf(row.path),
    type: row.type,
    title: row.title,
    revision: row.head,
    updated: timeOf(meta, row.updated),
    ...(row.conflicts > 0 && { conflicted: true }),
    ...(row.gone > 0 && { gone: true }),
    meta,
    deleted: row.deleted === 1,
  };
}
