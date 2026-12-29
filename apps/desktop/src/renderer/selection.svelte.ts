import { SvelteSet } from "svelte/reactivity";

/** What is chosen in a list, by address, so that it can contain more than the list has loaded. */
export class Selection {
  /**
   * What happens to all of them at the moment, such as "Deleting…", and how many the list had before.
   * Each one that is done leaves the list, and thousands take some seconds.
   */
  work = $state.raw<{ name: string; total: number } | null>(null);
  readonly #uris = new SvelteSet<string>();
  /** Where a range begins: what was clicked last. */
  #anchor: string | null = null;
  #range: string[] = [];

  get size(): number {
    return this.#uris.size;
  }
  get uris(): string[] {
    return [...this.#uris];
  }
  has(uri: string): boolean {
    return this.#uris.has(uri);
  }

  startAt(uri: string | null): void {
    this.#anchor = uri;
    this.#range = [];
  }
  toggle(uri: string): void {
    if (!this.#uris.delete(uri)) this.#uris.add(uri);
    this.startAt(uri);
  }
  /** Everything from the anchor to here, instead of the range before. */
  extend(uri: string, order: string[]): void {
    this.#anchor ??= uri;
    const ends = [order.indexOf(this.#anchor), order.indexOf(uri)];
    if (ends.includes(-1)) return this.toggle(uri);
    for (const last of this.#range) this.#uris.delete(last);
    this.#range = order.slice(Math.min(...ends), Math.max(...ends) + 1);
    for (const each of this.#range) this.#uris.add(each);
  }
  set(uris: string[]): void {
    this.clear();
    for (const uri of uris) this.#uris.add(uri);
  }
  /** Runs something with all of them, which are not chosen any more afterwards. */
  async handle(name: string, total: number, run: (uris: string[]) => Promise<void>): Promise<void> {
    this.work = { name, total };
    try {
      await run(this.uris);
      this.clear();
    } finally {
      this.work = null;
    }
  }
  clear(): void {
    this.#uris.clear();
    this.#range = [];
  }
}
