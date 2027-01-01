import { live } from "./core.svelte.ts";
import { troublesOf } from "./troubles.ts";

/** What the person has to see or to do, and whether that is known already. */
export class Waiting {
  limit = $state(20);
  // It changes with the time too, when something ends.
  readonly #overview = live("overview", () => ({ limit: this.limit }), 60_000);
  readonly #status = live("status");
  readonly #sources = live("listSubscriptions");
  readonly #agents = live("agents");

  constructor() {
    $effect(() => {
      const next = this.overview?.next;
      if (!next || next - Date.now() > 60_000) return;
      const timer = setTimeout(() => this.#overview.refresh?.(), next - Date.now() + 1);
      return () => clearTimeout(timer);
    });
  }

  readonly overview = $derived(this.#overview.data?.open ? this.#overview.data : undefined);
  readonly failed = $derived(
    this.#overview.failed ||
      this.#status.failed ||
      this.#agents.failed ||
      (this.#overview.data !== undefined && !this.overview),
  );
  readonly status = $derived(this.#status.data);
  readonly sources = $derived(this.#sources.failed ? undefined : this.#sources.data);
  readonly troubles = $derived(this.status ? troublesOf(this.status) : []);
  /** What the agents know about the person. */
  readonly agents = $derived(this.#agents.data);
  /** It changed during work that nobody watched, so no agent gets it before the person agrees. */
  readonly pageChange = $derived(this.agents?.page?.change?.waiting ? 1 : 0);
  /** While an extension starts, nobody can say that nothing waits. */
  readonly known = $derived(
    !this.failed &&
      this.status !== undefined &&
      this.agents !== undefined &&
      this.overview?.starting === false,
  );
  readonly count = $derived(
    (this.overview?.open.count ?? 0) +
      this.troubles.length +
      this.pageChange +
      (this.status?.paused ? 1 : 0),
  );
}
