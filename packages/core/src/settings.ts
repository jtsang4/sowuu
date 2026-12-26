import type { Values } from "@sowuu/sdk";
import type { z } from "zod";
import { format } from "./document.ts";
import { INDEX, pathOf } from "./names.ts";
import type { Store } from "./store.ts";

/** Settings that apply to all of the user's devices live next to the content and sync like it. */
const SPACE = "personal";

/**
 * A table of settings, one resource per row. They never appear in the context directory: an agent
 * that edits files must not be able to install code on every device.
 */
export class Settings<T extends object> {
  readonly #store: Store;
  readonly #prefix: string;
  readonly #schema: z.ZodType<T>;

  constructor(store: Store, name: string, schema: z.ZodType<T>) {
    this.#store = store;
    this.#prefix = `${SPACE}/system/${name}`;
    this.#schema = schema;
  }

  owns(path: string): boolean {
    return path.startsWith(`${this.#prefix}/`);
  }

  all(): Map<string, T> {
    const result = new Map<string, T>();
    for (const { uri, meta } of this.#store.list(this.#prefix, { includeSystem: true })) {
      const row = this.#schema.safeParse(meta);
      if (row.success) result.set(pathOf(uri).slice(this.#prefix.length + 1), row.data);
    }
    return result;
  }

  get(id: string): T | undefined {
    return this.all().get(id);
  }

  /** A stored file that belongs to a row, such as a lockfile. */
  file(id: string, name: string): string | undefined {
    const head = this.#store.head(`${this.#prefix}/${id}`);
    const entry = head?.files.find((f) => f.path === name);
    return entry && this.#store.blobs.read(entry)?.toString("utf8");
  }

  set(id: string, row: T, files: Record<string, string> = {}): void {
    const text = format(JSON.parse(JSON.stringify(row)) as Values, "");
    this.#store.put(`${this.#prefix}/${id}`, { ...files, [INDEX]: text }, { kind: "system" });
  }

  delete(id: string): void {
    this.#store.delete(`${this.#prefix}/${id}`);
  }
}
