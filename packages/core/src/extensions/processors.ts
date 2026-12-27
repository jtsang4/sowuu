import type { ChangedResource, ProcessorOutput, Values } from "@sowuu/sdk";
import { format } from "../document.ts";
import { checkOutputs } from "./answers.ts";
import { INDEX, isResourcePath, isWithin, uriOf } from "../names.ts";
import type { ResourceRow, Store } from "../store.ts";
import type { ExtensionManager, Running } from "./manager.ts";

const SPACE = "personal";
const DELAY = 2000;
const BATCH = 200;
const WINDOW = 600_000;
/** Runs for one resource within a window. */
const MAX_REPEATS = 20;
const MAX_BACKOFF = 3600_000;

/** How one processor is doing in one process of its extension. */
interface Progress {
  failures: number;
  error: string | null;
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
  readonly #progress = new WeakMap<Running, Map<string, Progress>>();
  #timer: NodeJS.Timeout | undefined;
  #due = 0;
  #work: Promise<void> | undefined;
  #stopped = false;

  constructor(store: Store, manager: ExtensionManager) {
    this.#store = store;
    this.#manager = manager;
  }

  /** Runs soon. Changes in quick succession lead to one run. */
  kick(delay = DELAY): void {
    const due = Date.now() + delay;
    if (this.#stopped || (this.#timer && this.#due <= due)) return;
    clearTimeout(this.#timer);
    this.#due = due;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      if (this.#work) return this.kick();
      this.#work = this.#runAll().finally(() => (this.#work = undefined));
    }, delay).unref();
  }

  /** Runs the processors of one extension now. Returns the errors by processor. */
  async runNow(running: Running): Promise<Map<string, string>> {
    const { processors } = running.contributions;
    while (this.#work) await this.#work;
    for (const { id } of processors) this.#progressOf(running, id).retryAt = 0;
    this.#work = this.#runAll().finally(() => (this.#work = undefined));
    await this.#work;
    return new Map(
      processors.flatMap(({ id }) => {
        const { error } = this.#progressOf(running, id);
        return error === null ? [] : [[id, error] as const];
      }),
    );
  }

  get busy(): boolean {
    return this.#work !== undefined;
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    clearTimeout(this.#timer);
    await this.#work;
  }

  /** The extension starts over when it is installed again. */
  forget(extension: string): void {
    this.#store.db.run("DELETE FROM processed WHERE processor LIKE ? || '/%'", extension);
  }

  async #runAll(): Promise<void> {
    for (const running of this.#manager.running()) {
      if (!this.#manager.processesHere(running.id)) continue;
      for (const processor of running.contributions.processors) {
        const progress = this.#progressOf(running, processor.id);
        const wait = progress.retryAt - Date.now();
        if (wait > 0) {
          this.kick(wait);
          continue;
        }
        try {
          while (!this.#stopped && (await this.#runOnce(running, processor, progress)));
          progress.failures = 0;
          progress.error = null;
        } catch (error) {
          if (this.#stopped) return;
          // It was stopped on purpose, and its successor starts with a clean slate.
          if (this.#manager.get(running.id) !== running) continue;
          progress.error = (error as Error).message;
          const name = `${running.id}/${processor.id}`;
          if (progress.failures === 0) {
            this.#store.notice("processor", null, `${name} failed: ${progress.error}`);
          }
          const backoff = Math.min(MAX_BACKOFF, 30_000 * 2 ** progress.failures++);
          progress.retryAt = Date.now() + backoff;
          this.kick(backoff);
        }
      }
    }
  }

  #progressOf(running: Running, processor: string): Progress {
    const all = this.#progress.get(running) ?? new Map<string, Progress>();
    this.#progress.set(running, all);
    const progress = all.get(processor) ?? {
      failures: 0,
      error: null,
      retryAt: 0,
      since: Date.now(),
      repeats: new Map(),
    };
    all.set(processor, progress);
    return progress;
  }

  /** Hands over one batch. Returns whether there may be more. */
  async #runOnce(
    running: Running,
    { id, watches }: { id: string; watches: readonly string[] },
    progress: Progress,
  ): Promise<boolean> {
    const key = `${running.id}/${id}`;
    const rows = this.#unseen(key, watches);
    if (rows.length === 0) return false;
    const own = (row: ResourceRow) =>
      this.#store.revision(row.head)?.origin?.extension === running.id;
    const changed = rows.filter((row) => !own(row));
    if (changed.length > 0) {
      this.#countRepeats(changed, progress);
      const answer = await running.process!.call("process", {
        processor: id,
        changed: changed.map(changedResource),
      });
      const outputs = checkOutputs(answer);
      if (this.#stopped) return false;
      for (const output of outputs) this.#save(running, output);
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
           WHERE substr(r.path, instr(r.path, '/') + 1) || '/' LIKE w.value || '/%')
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

  #save({ id, package: { manifest } }: Running, output: ProcessorOutput): void {
    const full = `${SPACE}/${output.path}`;
    if (!manifest.owns.some((o) => isWithin(output.path, o)) || !isResourcePath(full)) {
      throw new Error(`It may not write ${output.path}`);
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
  return {
    uri: uriOf(row.path),
    type: row.type,
    title: row.title,
    revision: row.head,
    updated: row.updated,
    meta: JSON.parse(row.meta) as Values,
    deleted: row.deleted === 1,
  };
}
