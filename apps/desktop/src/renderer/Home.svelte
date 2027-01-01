<script lang="ts">
  import { Button, count, Glyph, kindColor, Row, Rows, Section, t } from "@sowuu/ui";
  import AutomaticRuns from "./AutomaticRuns.svelte";
  import Card from "./Card.svelte";
  import { live } from "./core.svelte.ts";
  import { kindNames } from "./kinds.svelte.ts";
  import KnownChange from "./KnownChange.svelte";
  import Lattice from "./Lattice.svelte";
  import MayBeOld from "./MayBeOld.svelte";
  import { looked } from "./looked.svelte.ts";
  import { end, moment, today } from "./moments.ts";
  import { navigation } from "./navigation.svelte.ts";
  import Paused from "./Paused.svelte";
  import Setup from "./Setup.svelte";
  import Since from "./Since.svelte";
  import Troubles from "./Troubles.svelte";
  import { untrack } from "svelte";
  import type { Waiting } from "./waiting.svelte.ts";

  const { waiting }: { waiting: Waiting } = $props();
  const { overview, status, troubles } = $derived(waiting);
  const groups = live("groups");
  const nameOf = kindNames();
  let only = $state<string | null>(null);

  const kinds = $derived.by(() => {
    const totals: Record<string, number> = {};
    for (const { path, count: n } of groups.data ?? []) {
      const kind = path.split("/")[1] as string;
      totals[kind] = (totals[kind] ?? 0) + n;
    }
    return Object.entries(totals).sort((a, b) => b[1] - a[1]);
  });
  const total = $derived(kinds.reduce((sum, [, n]) => sum + n, 0));

  const unchecked = $derived(overview?.unchecked ?? []);
  const open = $derived(overview?.open.items ?? []);
  /** So many with everything that they say. The others have a line, until it is their turn. */
  const FIRST = 3;
  let more = $state(false);
  const rest = $derived(open.slice(FIRST));

  /** It is no use to hear of it for ever. */
  const WEEK = 7 * 24 * 3_600_000;
  const ended = $derived(
    (overview?.ended.items ?? []).filter(
      ({ date }) => (date?.time ?? 0) > Math.min(looked.since.time, Date.now() - WEEK),
    ),
  );
  const moreEnded = $derived(
    overview && ended.length === overview.ended.items.length && ended.length < overview.ended.count,
  );
  const above = $derived(new Set([...open, ...ended].map(({ uri }) => uri)));

  /**
   * After a change, for a moment: a second click of a double click must not answer what moved up, and nobody can have
   * read a new version so fast.
   */
  let moving = $state(false);
  const places = $derived(
    overview && [...open.map(({ uri, revision }) => `${uri} ${revision}`), more].join(),
  );
  let before: string | undefined;
  $effect(() => {
    const isFirst = before === undefined;
    before = places;
    if (isFirst) return;
    moving = true;
    const timer = setTimeout(() => (moving = false), 1000);
    return () => clearTimeout(timer);
  });

  const headline = $derived.by(() => {
    if (!waiting.known) return t("Checking for requests…");
    const n = waiting.count;
    if (n > 1) return t("{n} things are waiting for you", { n: count(n) });
    if (n === 1) return t("One thing is waiting for you");
    if (alone) return t("Nothing waiting on this device");
    if (unchecked.length || status?.unseen.length) return t("No requests found");
    return total === 0 ? t("Nothing here yet") : t("Nothing is waiting for you");
  });

  /** One that only missed its last check alarms nobody, and still is no reason to say that all is checked. */
  const old = $derived(status ? [...status.unseen, ...status.retrying] : []);
  /** When all that is collected here was looked at, if all of it works. */
  const checked = $derived.by(() => {
    if (old.length || status?.needs.some(({ subject }) => subject === "subscription")) return null;
    const here = (waiting.sources ?? []).filter((s) => s.enabled && s.here && !s.blocked);
    const times = here.map(({ state }) => state.lastRun);
    const isFine = here.every(({ state }) => !state.error);
    if (times.length === 0 || !isFine || times.includes(null)) return null;
    const time = moment(Math.min(...times.map(Number)));
    return here.length === 1
      ? t("{name} last checked {time}.", { name: t(here[0]!.title), time })
      : t("All {n} sources checked since {time}.", { n: here.length, time });
  });
  /** Something that another device has can be missing here. */
  const alone = $derived(status?.spaces.find((space) => space.state !== "idle" || !space.lastSync));

  const here = () => looked.here();
  $effect(() => {
    untrack(here);
    const timer = setInterval(() => looked.rest(), 60_000);
    return () => clearInterval(timer);
  });
</script>

<svelte:window onpointerdown={here} onkeydown={here} onwheel={here} onfocus={here} />

<main class="min-w-0 flex-1 overflow-y-auto">
  <div class="drag h-10"></div>
  {#if waiting.failed || groups.failed}
    <h1 class="wide mx-auto max-w-[800px] px-6 text-title">
      {t("Could not check what’s waiting")}
    </h1>
  {:else if overview && status && groups.data}
    <div class="mx-auto max-w-[800px] px-6 pb-16 @2xl:px-12">
      <AutomaticRuns {status} />
      <header class="enter">
        <p class="text-lead text-muted">{today()}</p>
        <h1
          aria-live="polite"
          class="wide clear-right mt-1 text-[32px]/[38px] font-semibold text-balance @2xl:text-display"
        >
          {headline}
        </h1>
        {#if total === 0}
          <p class="mt-2 text-lead text-muted">
            {t("You’ll see what your agents did and what they need from you here.")}
          </p>
        {/if}
        {#if ended.length > 0}
          <p class="mt-2 text-lead text-muted">
            {moreEnded
              ? t("At least {n} deadlines have passed.", { n: count(ended.length) })
              : ended.length === 1
                ? t("One deadline was missed.")
                : t("{n} deadlines were missed.", { n: count(ended.length) })}
          </p>
        {/if}
        {#if unchecked.length && waiting.known}
          <p class="mt-2 flex flex-wrap items-baseline gap-x-2 text-lead text-muted">
            {t("Not checked for requests")}
            {#each unchecked as kind (kind)}
              <button
                class="text-accent hover:underline"
                onclick={() =>
                  navigation.go({ name: "browse", prefix: `personal/${kind}`, uri: null })
                }
              >
                {nameOf(kind)}
              </button>
            {/each}
          </p>
        {/if}
        {#if alone?.state === "syncing"}
          <p class="mt-2 text-lead text-muted">
            {t("Checking for changes on your other devices…")}
          </p>
        {:else if alone}
          <p class="mt-2 text-lead text-warn">
            {alone.lastSync
              ? t("Last synced {time}. Other devices may have newer requests.", {
                  time: moment(alone.lastSync),
                })
              : t("Other devices are out of reach. Requests may be missing.")}
          </p>
        {:else if checked}
          <p class="mt-2 text-lead text-muted">{checked}</p>
        {/if}
        <MayBeOld sources={old} class="text-lead" />
      </header>
      {#if status.paused}
        <div class="mt-7"><Paused paused={status.paused} /></div>
      {/if}
      {#if open.length + troubles.length > 0}
        <div class="mt-7 grid gap-3">
          {#each open.slice(0, FIRST) as item (item.uri)}
            <Card {item} {moving} />
          {/each}
          {#if troubles.length > 0}<Troubles items={troubles} />{/if}
          {#if more}
            {#each rest as item (item.uri)}<Card {item} {moving} />{/each}
            {#if overview.open.count > open.length}
              <div><Button onclick={() => (waiting.limit += 20)}>{t("Show more")}</Button></div>
            {/if}
          {:else if rest.length > 0}
            <Rows>
              <Row
                title={t("{n} more are waiting", { n: count(overview.open.count - FIRST) })}
                detail={rest
                  .slice(0, 3)
                  .map(({ title }) => title)
                  .join(" · ")}
              >
                <Button onclick={() => (more = true)}>{t("Show")}</Button>
              </Row>
            </Rows>
          {/if}
        </div>
      {/if}
      {#if ended.length > 0}
        <div class="mt-11">
          <Section title={t("Missed deadlines")}>
            <Rows>
              {#each ended as item (item.uri)}
                <Row title={item.title} detail={t("Ended {time}", { time: end(item.date!) })}>
                  {#snippet icon()}<Glyph kind={item.type} />{/snippet}
                  <Button onclick={() => navigation.open(item.uri)}>{t("Show")}</Button>
                </Row>
              {/each}
            </Rows>
            {#if moreEnded}
              <Button onclick={() => (waiting.limit += 20)}>{t("Show more")}</Button>
            {/if}
          </Section>
        </div>
      {/if}
      {#if total === 0}
        <Setup />
      {:else}
        <KnownChange />
        <Since {above} />
        <section class="mt-12">
          <h2 class="wide text-lead font-semibold">{t("The past year")}</h2>
          <p class="mt-0.5 mb-4 text-muted">
            {t("Larger dots mark days with more items.")}
          </p>
          <Lattice
            days={overview.days}
            {only}
            {nameOf}
            onopen={(day) => {
              const prefix = groups.data?.find(({ path }) => path.split("/")[1] === only)?.path;
              navigation.go({
                name: "browse",
                prefix: prefix?.split("/").slice(0, 2).join("/") ?? "",
                uri: null,
                from: day,
                to: day,
              });
            }}
          />
          <div class="-mx-3 mt-4 flex flex-wrap gap-1">
            {#each kinds as [kind, n] (kind)}
              <button
                type="button"
                aria-pressed={only === kind}
                onclick={() => (only = only === kind ? null : kind)}
                class={[
                  "flex h-7 items-center gap-2 rounded-full px-3 transition-[background-color,opacity] duration-120",
                  only === kind ? "bg-select" : "hover:bg-hover",
                  only && only !== kind && "opacity-50",
                ]}
              >
                <span class="size-2 rounded-full bg-(--dot)" style:--dot={kindColor(kind)}></span>
                {nameOf(kind)}
                <span class="data text-muted">{count(n)}</span>
              </button>
            {/each}
          </div>
        </section>
      {/if}
    </div>
  {/if}
</main>
