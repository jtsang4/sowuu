import type { OverviewChanges } from "@sowuu/core/core";
import { changesSince, writtenAt } from "./changes.svelte.ts";
import { looked } from "./looked.svelte.ts";
import { dayBefore } from "./moments.ts";

/** What has changed since the person looked last, or in the period that they chose. */
export class News {
  readonly #overview: () => OverviewChanges | null;
  constructor(overview: () => OverviewChanges | null) {
    this.#overview = overview;
  }

  readonly #answer = changesSince(
    () => this.since,
    () => this.#overview(),
  );

  /** Days before today, or null for the last look. Who was never here sees a week. */
  before = $state<number | null>(null);
  readonly isLast = $derived(this.before === null && looked.last !== null);
  readonly since = $derived(
    this.isLast
      ? looked.since
      : { mark: null, time: new Date(`${dayBefore(this.before ?? 6)}T00:00`).getTime() },
  );

  readonly answer = $derived(this.#answer.data);
  readonly byDay = $derived(this.#answer.byDay);
  readonly failed = $derived(this.#answer.failed);
  /** In the order in which they were written, because that is the time beside them. What is settled comes last. */
  readonly changes = $derived(
    (this.answer?.changes ?? []).toSorted(
      (a, b) =>
        Number(a.settled ?? false) - Number(b.settled ?? false) || writtenAt(b) - writtenAt(a),
    ),
  );
  readonly count = $derived(
    (this.answer?.rest ?? []).reduce(
      (sum, r) => sum + r.new + r.changed + r.deleted + r.back,
      this.changes.length,
    ),
  );
  readonly deleted = $derived(
    (this.answer?.rest ?? []).reduce(
      (sum, r) => sum + r.deleted,
      this.changes.filter(({ change }) => change === "deleted").length,
    ),
  );
}
