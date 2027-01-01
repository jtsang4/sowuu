import type { ChangeAuthor, ResourceChange } from "@sowuu/sdk";
import { changesSince, writtenAt } from "./changes.svelte.ts";
import { looked } from "./looked.svelte.ts";
import { dayBefore } from "./moments.ts";

/** Somebody or a program saved it again, and a reader would find the same. */
const isSame = ({ change, files, moreFiles }: ResourceChange): boolean =>
  change === "changed" &&
  files !== undefined &&
  !moreFiles &&
  files.every((f) => f.change === "changed" && !f.reason && f.added === 0 && f.removed === 0);

/** The name under which the window writes what the person does there. */
const PERSON = "desktop";

/** What has changed since the person looked last, or in the period that they chose. */
export class News {
  readonly #above: () => Set<string>;
  readonly #extensions: () => Set<string>;
  /** Days before today, or null for the last look. Who was never here sees a week. */
  before = $state<number | null>(null);
  readonly isLast = $derived(this.before === null && looked.last !== null);
  readonly since = $derived(
    this.isLast
      ? looked.since
      : { mark: null, time: new Date(`${dayBefore(this.before ?? 6)}T00:00`).getTime() },
  );
  readonly #answer = changesSince(() => this.since);

  /**
   * `above`: addresses of what the Overview shows already. `extensions`: their IDs, which are also the names under which
   * they write.
   */
  constructor(above: () => Set<string>, extensions: () => Set<string>) {
    this.#above = above;
    this.#extensions = extensions;
  }

  readonly answer = $derived(this.#answer.data);
  readonly failed = $derived(this.#answer.failed);
  /** In the order in which they were written, because that is the time beside them. */
  readonly changes = $derived(
    (this.answer?.changes ?? [])
      .filter((change) => !this.#above().has(change.uri) && !isSame(change))
      .sort((a, b) => writtenAt(b) - writtenAt(a)),
  );
  /** What did not fit into the answer counts too. Conflicts are above. */
  readonly #unlisted = $derived(
    (this.answer?.rest ?? []).reduce(
      (sum, r) => sum + r.new + r.changed + r.deleted + r.back - r.conflicted,
      0,
    ),
  );
  /**
   * How many things changed. What the person did in a window is no news to them, and what an extension notes for itself,
   * such as that it has read an answer, is none to anybody.
   */
  readonly count = $derived(
    this.changes.filter(({ by }) => {
      const isKnown = ({ actor }: ChangeAuthor) =>
        actor === PERSON || (actor !== null && this.#extensions().has(actor));
      return by.length === 0 || !by.every(isKnown);
    }).length + this.#unlisted,
  );
}
