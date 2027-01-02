<script lang="ts">
  import { needsPerson } from "@sowuu/core/dates";
  import { isStaleAgent } from "@sowuu/core/messages";
  import { Button, count, Glyph, Row, Rows, Section, t } from "@sowuu/ui";
  import Authored from "./Authored.svelte";
  import AutomaticRuns from "./AutomaticRuns.svelte";
  import BringFolder from "./BringFolder.svelte";
  import { chosen } from "./chosen.svelte.ts";
  import { call, live, Task } from "./core.svelte.ts";
  import KnownChange from "./KnownChange.svelte";
  import MayBeOld from "./MayBeOld.svelte";
  import Overdue from "./Overdue.svelte";
  import { looked } from "./looked.svelte.ts";
  import { end, moment, today, weekAgo } from "./moments.ts";
  import { navigation } from "./navigation.svelte.ts";
  import { News } from "./news.svelte.ts";
  import Paused from "./Paused.svelte";
  import Setup from "./Setup.svelte";
  import Since from "./Since.svelte";
  import Troubles from "./Troubles.svelte";
  import { syncProblem } from "./wording.ts";
  import { Turn, unsent } from "./turn.svelte.ts";
  import Unsent from "./Unsent.svelte";
  import Waits from "./Waits.svelte";
  import { untrack } from "svelte";
  import type { Waiting } from "./waiting.svelte.ts";

  const { waiting }: { waiting: Waiting } = $props();
  const { overview, status, troubles } = $derived(waiting);
  const groups = live("groups");
  const types = live("types");
  const hasOverview = $derived(types.data?.some((x) => Boolean(x.overview)) ?? false);
  const total = $derived((groups.data ?? []).reduce((sum, group) => sum + group.count, 0));
  const open = $derived(overview?.open.items ?? []);
  const off = $derived(overview?.off ?? []);
  const turnOn = new Task((id: string) => call("enableExtension", { id, enabled: true }));
  const turn = new Turn(
    () => overview && { items: open, revisions: overview.open.revisions ?? [] },
  );
  /** Kept here, because the rows that open it can go when the folder arrives, and its next step is still to do. */
  let bringing = $state(false);

  /** Count the whole period, even when only the first few fit on the page. */
  const deadlines = $derived(
    (
      overview?.ended.deadlines ??
      overview?.ended.items.map(({ revision, date }) => ({ revision, end: date!.end })) ??
      []
    ).filter(({ end }) => end > Math.min(looked.since.time, weekAgo())),
  );
  const ended = $derived(overview?.ended.items.slice(0, deadlines.length) ?? []);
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
    const card = turn.items[turn.place];
    if (card) cards.revisions.add(card.revision);
    return {
      shown: [
        ...(overview?.open.revisions ?? open.map(({ revision }) => revision)),
        ...(overview?.overdue.items.slice(0, 4) ?? []).map(({ revision }) => revision),
        ...deadlines.map(({ revision }) => revision),
        ...(status?.conflicts ?? []).map(({ revision }) => revision),
        ...(page?.change ? [page.change.revision] : []),
      ],
      cards: [...cards.revisions],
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
        turn.open,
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

  /** Whoever answered with the cards goes on there, and after the last one at the top. Nobody else is taken anywhere. */
  let cardsAt = $state<HTMLElement>();
  let title = $state<HTMLElement>();
  let isHere = false;
  const here = ({ target }: Event) => {
    isHere = !!cardsAt?.contains(target as Node);
    if (isHere) turn.engage();
  };
  $effect(() => {
    void turn.open;
    if (isHere) (cardsAt?.querySelector("article") ?? title)?.focus();
  });
  /** Its card is gone, and their text was not sent. */
  const isUnsent = $derived(
    unsent.text !== "" &&
      !unsent.isBusy &&
      overview !== undefined &&
      !overview.open.revisions?.includes(unsent.revision) &&
      !turn.items.some((item) => item.uri === unsent.uri && needsPerson(item)),
  );

  const waits = $derived.by(() => {
    if (!waiting.known) return t("Checking…");
    if (waiting.count > 1) return t("{n} things are waiting for you", { n: count(waiting.count) });
    return waiting.count === 1 ? t("One thing is waiting for you") : null;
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
  /** Agent-only repairs stay out of troubles, but after two days the person hears what is old. */
  const staleAgent = $derived((status?.forAgent ?? []).filter((need) => isStaleAgent(need)));

  /** The only thing that is always known: how much is different here. */
  const changed = $derived.by(() => {
    if (news.failed) return t("Could not check what has changed");
    if (!waiting.known || !news.answer) return t("Checking…");
    if (news.byDay) return t("Could not compare with your last visit");
    const isSoFar =
      alone !== undefined ||
      old.length > 0 ||
      staleAgent.length > 0 ||
      !!status?.needs.length ||
      news.answer.notedFrom !== undefined;
    // The page that the agents read is shown among the changes, until the person has seen it.
    const isPageNews = page?.change && !page.change.waiting;
    const n = news.count + (isPageNews ? 1 : 0);
    const removed = news.deleted;
    const collected = news.answer.collected.reduce(
      (sum, g) => sum + g.new + g.changed + g.deleted + g.back,
      0,
    );
    if (n > 0 && collected > 0) {
      const other = n - removed;
      const changes =
        removed === n
          ? removed === 1
            ? t("One page deleted")
            : t("{n} pages deleted", { n: count(removed) })
          : removed > 0
            ? t("{changes}, {deleted} deleted", {
                changes: other === 1 ? t("1 change") : t("{n} changes", { n: count(other) }),
                deleted: count(removed),
              })
            : n === 1
              ? t("1 change")
              : t("{n} changes", { n: count(n) });
      return isSoFar
        ? t("{changes}, {collected} collected so far", { changes, collected: count(collected) })
        : t("{changes}, {collected} collected", { changes, collected: count(collected) });
    }
    if (removed > 0 && removed === n) {
      if (removed === 1) return isSoFar ? t("One page deleted so far") : t("One page deleted");
      return isSoFar
        ? t("{n} pages deleted so far", { n: count(removed) })
        : t("{n} pages deleted", { n: count(removed) });
    }
    if (removed > 0 && n > removed) {
      const other = n - removed;
      const changes = other === 1 ? t("1 change") : t("{n} changes", { n: count(other) });
      return isSoFar
        ? t("{changes}, {deleted} deleted so far", { changes, deleted: count(removed) })
        : t("{changes}, {deleted} deleted", { changes, deleted: count(removed) });
    }
    if (n > 1)
      return isSoFar ? t("{n} changes so far", { n: count(n) }) : t("{n} changes", { n: count(n) });
    if (n === 1) return isSoFar ? t("One change so far") : t("One change");
    if (news.answer.collected.length > 0 && authored.length > 0)
      return isSoFar
        ? t("Otherwise only collected content is new so far")
        : t("Otherwise only collected content is new");
    if (news.answer.collected.length > 0)
      return isSoFar
        ? t("Only collected content is new so far")
        : t("Only collected content is new");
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
      !authored.length &&
      !news.changes.length &&
      !news.answer.rest.length &&
      !news.answer.collected.length,
  );
  const headline = $derived(
    empty && waiting.known && !waits
      ? t("Nothing here yet")
      : (waits ?? (news.byDay ? null : written) ?? changed),
  );

  /** The headline is enough for the changes only while they stand right below it. */
  const isApart = $derived(
    turn.items.length + troubles.length + off.length + (overview?.overdue?.count ?? 0) > 0,
  );

  let seenUris: Set<string> | undefined;
  let arrival = $state("");
  $effect(() => {
    if (!overview) return;
    const current = new Set(open.map(({ uri }) => uri));
    if (seenUris) {
      const arrived = open.find(({ uri }) => !seenUris!.has(uri));
      if (arrived) arrival = t("New waiting item: {title}", { title: arrived.title });
    }
    seenUris = current;
  });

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

<svelte:window onpointerdowncapture={here} onfocusincapture={here} />

<main class="min-w-0 flex-1 overflow-y-auto">
  <div class="drag h-10"></div>
  {#if waiting.failed || groups.failed}
    <h1 class="wide mx-auto max-w-[800px] px-6 text-title">
      {t("Could not check what’s waiting")}
    </h1>
  {:else if overview && status && groups.data}
    <div class="mx-auto max-w-[800px] px-6 pb-16 @2xl:px-12">
      <div role="status" aria-live="polite" aria-atomic="true" class="sr-only">{arrival}</div>
      {#if !status.automaticPause}<AutomaticRuns {status} />{/if}
      <header class="enter">
        <p class="text-lead text-muted">{today()}</p>
        <h1
          bind:this={title}
          tabindex="-1"
          aria-live="polite"
          class="wide clear-right mt-1 outline-none text-[32px]/[38px] font-semibold text-balance @2xl:text-display"
        >
          {headline}
        </h1>
        {#if empty}
          <p class="mt-2 text-lead text-muted">
            {hasOverview
              ? t("You’ll see what changed and what needs you here.")
              : t("New and changed files appear here.")}
          </p>
        {/if}
        {#if alone?.state === "syncing"}
          <p class="mt-2 text-lead text-muted">
            {t("Checking for changes on your other devices…")}
          </p>
        {:else if alone && !syncProblem(alone)}
          <p class="mt-2 text-lead text-warn">
            {alone.lastSync
              ? t("Last synced {time}. Newer changes may be on your other devices.", {
                  time: moment(alone.lastSync),
                })
              : t("Other devices are out of reach. Changes may be missing.")}
          </p>
        {/if}
        <MayBeOld
          sources={old}
          stale={staleAgent}
          olderFormat={status.olderFormat}
          class="text-lead"
        />
      </header>
      {#if status.automaticPause}
        <div class="mt-7"><AutomaticRuns {status} /></div>
      {/if}
      {#if status.paused}
        <div class="mt-7"><Paused paused={status.paused} /></div>
      {/if}
      {#if isUnsent}<Unsent />{/if}
      {#if turn.items.length + troubles.length + waiting.pageChange > 0}
        <div class="mt-7 grid gap-3" bind:this={cardsAt}>
          <Waits {turn} {moving} />
          {#if overview.open.count > turn.items.length}
            <div><Button onclick={() => (waiting.limit += 20)}>{t("Show more")}</Button></div>
          {/if}
          {#if waiting.agents && waiting.pageChange}
            <KnownChange known={waiting.agents} {moving} />
          {/if}
          {#if troubles.length > 0}<Troubles items={troubles} />{/if}
        </div>
      {/if}
      {#if overview.overdue}
        <Overdue {...overview.overdue} besides={waiting.count > 0} />
      {/if}
      {#if off.length > 0}
        <div class="mt-7">
          <Rows>
            {#each off as { id, title, count: n, kind, titles } (id)}
              <Row
                title={
                  kind === "overdue"
                    ? n === 1
                      ? t("{title} is turned off (1 overdue)", { title: t(title) })
                      : t("{title} is turned off ({n} overdue)", { title: t(title), n: count(n) })
                    : n === 1
                      ? t("{title} is turned off (1 open)", { title: t(title) })
                      : t("{title} is turned off ({n} open)", { title: t(title), n: count(n) })
                }
                detail={titles.join(" · ")}
              >
                <Button disabled={turnOn.busy} onclick={() => turnOn.run(id)}>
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
        <Since
          {news}
          device={status.device.name}
          heading={headline !== changed ? changed : isApart ? t("Changes") : null}
        >
          {#if waiting.agents && !waiting.pageChange}
            <KnownChange known={waiting.agents} {moving} />
          {/if}
        </Since>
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
            {#if deadlines.length > ended.length}
              <Button onclick={() => (waiting.limit += 20)}>{t("Show more")}</Button>
            {/if}
          </Section>
        </div>
      {/if}
    </div>
  {/if}
</main>

{#if bringing}<BringFolder onclose={() => (bringing = false)} />{/if}
