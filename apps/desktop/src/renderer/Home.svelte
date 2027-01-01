<script lang="ts">
  import { Button, count, Glyph, Row, Rows, Section, t } from "@sowuu/ui";
  import Authored from "./Authored.svelte";
  import AutomaticRuns from "./AutomaticRuns.svelte";
  import BringFolder from "./BringFolder.svelte";
  import Card from "./Card.svelte";
  import { chosen } from "./chosen.svelte.ts";
  import { call, live, Task } from "./core.svelte.ts";
  import { typeTitle } from "./kinds.svelte.ts";
  import KnownChange from "./KnownChange.svelte";
  import MayBeOld from "./MayBeOld.svelte";
  import { looked } from "./looked.svelte.ts";
  import { end, moment, today, weekAgo } from "./moments.ts";
  import { navigation } from "./navigation.svelte.ts";
  import { News } from "./news.svelte.ts";
  import Paused from "./Paused.svelte";
  import Setup from "./Setup.svelte";
  import Since from "./Since.svelte";
  import Troubles from "./Troubles.svelte";
  import { untrack } from "svelte";
  import type { Waiting } from "./waiting.svelte.ts";

  const { waiting }: { waiting: Waiting } = $props();
  const { overview, status, troubles } = $derived(waiting);
  const titleOfType = typeTitle();
  const groups = live("groups");
  const total = $derived((groups.data ?? []).reduce((sum, group) => sum + group.count, 0));
  const open = $derived(overview?.open.items ?? []);
  const overdue = $derived(overview?.overdue?.items ?? []);
  const overdueCount = $derived(overview?.overdue?.count ?? 0);
  const disabled = $derived(overview?.disabled ?? []);
  const turnOn = new Task((id: string) => call("enableExtension", { id, enabled: true }));
  const disabledLabel = (item: (typeof disabled)[number]) => {
    const title = t(item.title);
    if (item.open > 0 && item.overdue > 0)
      return t("{title} is turned off ({open} open, {overdue} overdue)", {
        title,
        open: count(item.open),
        overdue: count(item.overdue),
      });
    if (item.open > 0)
      return item.open === 1
        ? t("{title} is turned off (1 open)", { title })
        : t("{title} is turned off ({n} open)", { title, n: count(item.open) });
    return item.overdue === 1
      ? t("{title} is turned off (1 overdue)", { title })
      : t("{title} is turned off ({n} overdue)", { title, n: count(item.overdue) });
  };
  /** So many with everything that they say. The others have a line, until it is their turn. */
  const FIRST = 3;
  let more = $state(false);
  let moreOverdue = $state(false);
  /** Kept here, because the rows that open it can go when the folder arrives, and its next step is still to do. */
  let bringing = $state(false);
  const rest = $derived(open.slice(FIRST));
  const shownOverdue = $derived(
    moreOverdue || overdue.length <= FIRST + 1 ? overdue : overdue.slice(0, FIRST),
  );
  const hiddenOverdue = $derived(overdueCount - shownOverdue.length);

  /** Count the whole period, even when only the first few fit on the page. */
  const deadlines = $derived(
    (
      overview?.ended.deadlines ??
      overview?.ended.items.map(({ revision, date }) => ({ revision, end: date!.end })) ??
      []
    ).filter(({ end }) => end > Math.min(looked.since.time, weekAgo())),
  );
  const ended = $derived(overview?.ended.items.slice(0, deadlines.length) ?? []);
  const recent = $derived(deadlines.filter(({ end }) => end > looked.since.time));
  const page = $derived(waiting.agents?.page);

  // Only a direct answer to a card shown on this visit can disappear with it.
  const cards = { visit: 0, revisions: new Set<string>() };
  // Only an extension can say that it writes for the person. One that starts again later must not empty the page.
  let hasStarted = false;
  const news = new News(() => {
    hasStarted ||= overview?.starting === false;
    if (!hasStarted) return null;
    if (cards.visit !== looked.since.time) cards.revisions.clear();
    cards.visit = looked.since.time;
    for (const { revision } of more ? open : open.slice(0, FIRST)) cards.revisions.add(revision);
    return {
      shown: [
        ...(overview?.open.revisions ?? open.map(({ revision }) => revision)),
        ...recent.map(({ revision }) => revision),
        ...(status?.conflicts ?? []).map(({ revision }) => revision),
        ...(page?.change ? [page.change.revision] : []),
      ],
      cards: [...cards.revisions],
      earlier: deadlines.slice(recent.length).map(({ revision }) => revision),
    };
  });

  /**
   * After a change, for a moment: a second click of a double click must not answer what moved up, and nobody can have
   * read a new version so fast.
   */
  let moving = $state(false);
  const places = $derived(
    overview &&
      [
        ...open.map(({ uri, revision }) => `${uri} ${revision}`),
        page?.change?.revision,
        more,
      ].join(),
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

  const waits = $derived.by(() => {
    if (!waiting.known) return t("Checking…");
    if (waiting.count > 1) return t("{n} things are waiting for you", { n: count(waiting.count) });
    return waiting.count === 1 ? t("One thing is waiting for you") : null;
  });
  /** It stays for a week, and is the news of one morning. */
  const missed = $derived.by(() => {
    // Only a mark can distinguish a late arrival from a deadline the person already saw that day.
    const n =
      recent.length +
      (news.isLast && news.since.mark && !news.byDay ? (news.answer?.missed ?? 0) : 0);
    if (n > 1) return t("{n} deadlines were missed", { n: count(n) });
    return n === 1 ? t("One deadline was missed") : null;
  });
  const overdueHeading = $derived.by(() => {
    if (overdueCount > 1) return t("{n} things are overdue", { n: count(overdueCount) });
    return overdueCount === 1 ? t("One thing is overdue") : null;
  });

  const authored = $derived(news.answer?.authored ?? []);
  const written = $derived.by(() => {
    if (authored.length > 1)
      return t("{n} things were written for you", { n: count(authored.length) });
    return authored.length === 1 ? t("One thing was written for you") : null;
  });

  /** Something that another device has can be missing here. */
  const alone = $derived(status?.spaces.find((space) => space.state !== "idle" || !space.lastSync));
  /** One that only missed its last check alarms nobody, and still is no reason to say that this is all. */
  const old = $derived(status ? [...status.unseen, ...status.retrying] : []);

  /** The only thing that is always known: how much is different here. */
  const changed = $derived.by(() => {
    if (news.failed) return t("Could not check what has changed");
    if (!waiting.known || !news.answer) return t("Checking…");
    if (news.byDay) return t("Could not compare with your last visit");
    const isSoFar =
      alone !== undefined ||
      old.length > 0 ||
      !!status?.needs.length ||
      disabled.length > 0 ||
      news.answer.notedFrom !== undefined;
    // The page that the agents read is shown among the changes, until the person has seen it.
    const isPageNews = page?.change && !page.change.waiting;
    const n = news.count + (isPageNews ? 1 : 0);
    if (n > 1)
      return isSoFar ? t("{n} changes so far", { n: count(n) }) : t("{n} changes", { n: count(n) });
    if (n === 1) return isSoFar ? t("One change so far") : t("One change");
    if (news.answer.collected.length > 0 && authored.length > 0)
      return isSoFar
        ? t("Otherwise only imports are new so far")
        : t("Otherwise only imports are new");
    if (news.answer.collected.length > 0)
      return isSoFar ? t("Only imports are new so far") : t("Only imports are new");
    if (news.answer.answered || authored.length > 0)
      return isSoFar ? t("Nothing else has changed so far") : t("Nothing else has changed");
    return isSoFar ? t("No changes so far") : t("No changes");
  });
  const empty = $derived(
    total === 0 &&
      news.before === null &&
      news.answer &&
      !news.byDay &&
      !news.answer.answered &&
      !page?.change &&
      !overdueCount &&
      !disabled.length &&
      !authored.length &&
      !news.changes.length &&
      !news.answer.rest.length &&
      !news.answer.collected.length,
  );
  const headline = $derived(
    empty && waiting.known && !waits
      ? t("Nothing here yet")
      : (waits ?? missed ?? overdueHeading ?? (news.byDay ? null : written) ?? changed),
  );

  $effect(() => {
    if (waiting.known && !groups.failed && groups.data && news.answer)
      return looked.watch(news.before === null ? news.answer.mark : undefined);
  });
  $effect(() => {
    untrack(() => looked.rest());
    const timer = setInterval(() => looked.rest(), 60_000);
    return () => clearInterval(timer);
  });
</script>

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
        {#if empty}
          <p class="mt-2 text-lead text-muted">
            {t("You’ll see what your agents did and what they need from you here.")}
          </p>
        {/if}
        {#if alone?.state === "syncing"}
          <p class="mt-2 text-lead text-muted">
            {t("Checking for changes on your other devices…")}
          </p>
        {:else if alone}
          <p class="mt-2 text-lead text-warn">
            {alone.lastSync
              ? t("Last synced {time}. Newer changes may be on your other devices.", {
                  time: moment(alone.lastSync),
                })
              : t("Other devices are out of reach. Changes may be missing.")}
          </p>
        {/if}
        <MayBeOld sources={old} class="text-lead" />
      </header>
      {#if status.paused}
        <div class="mt-7"><Paused paused={status.paused} /></div>
      {/if}
      {#if open.length + troubles.length + waiting.pageChange > 0}
        <div class="mt-7 grid gap-3">
          {#each open.slice(0, FIRST) as item (item.uri)}
            <Card {item} {moving} />
          {/each}
          {#if waiting.agents && waiting.pageChange}
            <KnownChange known={waiting.agents} {moving} />
          {/if}
          {#if troubles.length > 0}<Troubles items={troubles} />{/if}
          {#if more}
            {#each rest as item (item.uri)}<Card {item} {moving} />{/each}
            {#if overview.open.count > open.length}
              <div><Button onclick={() => (waiting.limit += 20)}>{t("Show more")}</Button></div>
            {/if}
          {:else if rest.length > 0}
            <Rows>
              <Row
                title={
                  overview.open.count - FIRST === 1
                    ? t("One more is waiting")
                    : t("{n} more are waiting", { n: count(overview.open.count - FIRST) })
                }
                detail={rest
                  .slice(0, 3)
                  .map(({ title }) => title)
                  .join(" · ")}
              >
                <Button onclick={() => (more = true)}>{t("Show them")}</Button>
              </Row>
            </Rows>
          {/if}
        </div>
      {/if}
      {#if missed}{@render missedList()}{/if}
      {#if overdueCount > 0}{@render overdueList()}{/if}
      {#if disabled.length > 0}
        <div class="mt-7">
          <Rows>
            {#each disabled as item (item.extension)}
              <Row title={disabledLabel(item)} detail={item.sample.join(" · ")}>
                <Button disabled={turnOn.busy} onclick={() => turnOn.run(item.extension)}>
                  {t("Turn on")}
                </Button>
              </Row>
            {/each}
          </Rows>
        </div>
      {/if}
      {#if written !== null}
        <Authored items={authored} heading={headline === written ? null : written} />
      {/if}
      {#if empty}
        <Setup empty onbring={() => (bringing = true)} />
      {:else}
        {#if chosen.folder}<Setup empty={false} onbring={() => (bringing = true)} />{/if}
        <Since {news} device={status.device.name} heading={headline === changed ? null : changed}>
          {#if waiting.agents && !waiting.pageChange}
            <KnownChange known={waiting.agents} {moving} />
          {/if}
        </Since>
      {/if}
      {#if !missed && ended.length > 0}{@render missedList()}{/if}
    </div>
  {/if}
</main>

{#if bringing}<BringFolder onclose={() => (bringing = false)} />{/if}

{#snippet overdueList()}
  <section class={headline === overdueHeading ? "mt-5" : "mt-11"} aria-label={t("Overdue")}>
    {#if headline !== overdueHeading}
      <h2 class="wide text-lead font-semibold">{overdueHeading}</h2>
    {/if}
    <ol class="-mr-3 mt-2">
      {#each shownOverdue as item (item.uri)}
        <li>
          <button
            type="button"
            onclick={() => navigation.open(item.uri)}
            class="flex h-8 w-full items-center gap-3 rounded-lg pr-3 pl-1 text-left transition-colors duration-120 hover:bg-hover"
          >
            <span class="text-muted"><Glyph kind={item.type} /></span>
            <span class="min-w-0 flex-1 truncate">{item.title}</span>
            <span class="shrink-0 text-small text-faint">{titleOfType(item.type)}</span>
            <span class="shrink-0 text-small text-danger">
              {t("Due {time}", { time: end(item.date) })}
            </span>
          </button>
        </li>
      {/each}
    </ol>
    {#if hiddenOverdue > 0}
      <button
        type="button"
        class="h-8 pl-6.5 text-accent hover:underline"
        onclick={() => {
          if (overdue.length > shownOverdue.length) moreOverdue = true;
          else waiting.limit += 20;
        }}
      >
        {t("{n} more", { n: count(hiddenOverdue) })}
      </button>
    {/if}
  </section>
{/snippet}

{#snippet missedList()}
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
      {#if deadlines.length > ended.length}
        <Button onclick={() => (waiting.limit += 20)}>{t("Show more")}</Button>
      {/if}
    </Section>
  </div>
{/snippet}
