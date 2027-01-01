<script lang="ts">
  import { ago, count, Glyph, kindColor, longDay, Section, t } from "@sowuu/ui";
  import Attention from "./Attention.svelte";
  import AutomaticRuns from "./AutomaticRuns.svelte";
  import { live } from "./core.svelte.ts";
  import { kindNames } from "./kinds.svelte.ts";
  import KnownChange from "./KnownChange.svelte";
  import Lattice from "./Lattice.svelte";
  import { navigation } from "./navigation.svelte.ts";
  import Paused from "./Paused.svelte";
  import Setup from "./Setup.svelte";

  const overview = live("overview");
  const status = live("status");
  const groups = live("groups");
  const devices = live("devices", () => ({}));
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

  const authorOf = (actor: string | null, device: string) =>
    [
      actor,
      device === status.data?.device.id
        ? status.data.device.name
        : devices.data?.find((d) => d.id === device)?.name,
    ]
      .filter(Boolean)
      .join(" @ ");
</script>

<main class="min-w-0 flex-1 overflow-y-auto">
  <div class="drag h-10"></div>
  {#if overview.data && status.data && groups.data}
    {const { paused } = $derived(status.data)}
    <div class="mx-auto max-w-[944px] px-6 pb-16 @2xl:px-12">
      <AutomaticRuns status={status.data} />
      <header class="enter">
        <h1 class="wide text-[32px]/[38px] font-semibold @2xl:text-display">
          {total === 0 ? t("Nothing here yet") : t("{n} pieces of context", { n: count(total) })}
        </h1>
        <p class="mt-2 text-lead text-muted">
          {overview.data.first
            ? t("Kept since {date}, for whichever agent you use next.", {
                date: longDay(overview.data.first),
              })
            : t("What you add stays here, whichever agent you use next.")}
        </p>
      </header>
      {#if paused}
        <div class="mt-8"><Paused {paused} /></div>
      {/if}
      <Setup empty={total === 0} />
      <KnownChange />
      <figure class="mt-9">
        <Lattice
          days={overview.data.days}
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
        {#if total > 0}
          <figcaption class="-mx-3 mt-4 flex flex-wrap gap-1">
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
          </figcaption>
        {/if}
      </figure>
      <div class="mt-11">
        <Attention status={status.data} />
        {#if overview.data.latest.length > 0}
          <Section title={t("Latest changes")}>
            <ol class="-mx-3">
              {#each overview.data.latest as change (change.uri)}
                <li>
                  <button
                    type="button"
                    onclick={() => navigation.open(change.uri)}
                    class="flex h-9 w-full items-center gap-3 rounded-lg px-3 text-left transition-colors duration-120 hover:bg-hover"
                  >
                    <span class="text-muted"><Glyph kind={change.type} /></span>
                    <span class="flex min-w-0 flex-1 items-baseline gap-2">
                      <span class="truncate">{change.title}</span>
                      {#if change.gone}
                        <span class="text-small whitespace-nowrap text-muted">
                          {t("Gone at its source")}
                        </span>
                      {/if}
                    </span>
                    <span class="data hidden max-w-56 truncate text-muted @2xl:block">
                      {authorOf(change.actor, change.device)}
                    </span>
                    <span class="w-24 shrink-0 text-right text-small text-faint">
                      {ago(change.time)}
                    </span>
                  </button>
                </li>
              {/each}
            </ol>
          </Section>
        {/if}
      </div>
    </div>
  {/if}
</main>
