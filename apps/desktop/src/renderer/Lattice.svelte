<!-- One core for each day of the past year. Its area shows how much that day left
  behind, and its colour what most of it was. -->
<script lang="ts">
  import { count, kindColor, longDay, t } from "@sowuu/ui";

  interface Props {
    days: { day: string; type: string; count: number }[];
    /** Shows a single kind. */
    only: string | null;
    nameOf: (type: string) => string;
  }
  const { days, only, nameOf }: Props = $props();

  const WEEKS = 53;
  const CELL = 16;
  const TOP = 18;
  const WIDTH = WEEKS * CELL;
  const HEIGHT = TOP + 7 * CELL;

  const month = new Intl.DateTimeFormat(navigator.language, { month: "short" });
  const weeks = $derived.by(() => {
    const kinds = Object.groupBy(days, ({ day }) => day);
    const today = new Date();
    today.setHours(12, 0, 0, 0);
    const weekday = (today.getDay() + 6) % 7;
    return Array.from({ length: WEEKS }, (_, week) =>
      Array.from({ length: 7 }, (_, day) => {
        const date = new Date(today);
        date.setDate(today.getDate() - weekday + day - (WEEKS - 1 - week) * 7);
        if (date > today) return null;
        const found = kinds[date.toLocaleDateString("sv")] ?? [];
        const shown = only ? found.filter(({ type }) => type === only) : found;
        const size = shown.reduce((sum, { count: n }) => sum + n, 0);
        const most = shown.toSorted((a, b) => b.count - a.count)[0]?.type ?? "";
        return { date, kinds: found, size, most };
      }),
    );
  });
  const sizes = $derived(weeks.flat().flatMap((cell) => (cell?.size ? [cell.size] : [])));
  // One exceptional day, such as a first import, must not shrink all others to dots.
  const largest = $derived(
    Math.max(4, sizes.toSorted((a, b) => a - b)[Math.floor(sizes.length * 0.95)] ?? 0),
  );
  const radius = (n: number) => (n ? 2 + 5 * Math.sqrt(Math.min(1, n / largest)) : 1.25);

  let at = $state.raw<{ week: number; day: number } | null>(null);
  const pointed = $derived(at && weeks[at.week]?.[at.day]);
  const flipped = $derived((at?.week ?? 0) > WEEKS / 2);

  function onpointermove(event: PointerEvent & { currentTarget: Element }) {
    const box = event.currentTarget.getBoundingClientRect();
    const scale = WIDTH / box.width;
    const week = Math.floor(((event.clientX - box.left) * scale) / CELL);
    const day = Math.floor(((event.clientY - box.top) * scale - TOP) / CELL);
    if (!weeks[week]?.[day]) at = null;
    else if (at?.week !== week || at.day !== day) at = { week, day };
  }
</script>

<!-- In a narrow window the older months are cut off, so that the rest stays readable. -->
<div class="flex justify-end overflow-x-clip">
  <div class="relative w-full min-w-170 shrink-0">
    <svg
      viewBox="0 0 {WIDTH} {HEIGHT}"
      class="block w-full"
      role="img"
      aria-label={t("{n} in the past year", { n: sizes.reduce((a, b) => a + b, 0) })}
      {onpointermove}
      onpointerleave={() => (at = null)}
    >
      {#each weeks as week, x (x)}
        <g class="enter" style:animation-delay="{x * 5}ms">
          {#if week[0] && week[0].date.getDate() <= 7 && x < WEEKS - 2}
            <text x={x * CELL + 3} y="8" class="fill-faint text-[9.5px]">
              {month.format(week[0].date)}
            </text>
          {/if}
          {#each week as cell, y (y)}
            {#if cell}
              <circle
                cx={x * CELL + CELL / 2}
                cy={TOP + y * CELL + CELL / 2}
                r={radius(cell.size)}
                fill={cell.size ? kindColor(cell.most) : "var(--line-strong)"}
              />
            {/if}
          {/each}
        </g>
      {/each}
      {#if at}
        <circle
          cx={at.week * CELL + CELL / 2}
          cy={TOP + at.day * CELL + CELL / 2}
          r="7.6"
          fill="none"
          stroke="var(--ink)"
          stroke-width="1.2"
        />
      {/if}
    </svg>
    {#if at && pointed}
      <div
        class={[
          "pointer-events-none absolute z-10 min-w-40 rounded-[10px] bg-raised px-3 py-2 shadow-float",
          flipped && "-translate-x-full",
        ]}
        style:left="{((at.week + (flipped ? -0.2 : 1.2)) / WEEKS) * 100}%"
        style:top="{((TOP + at.day * CELL) / HEIGHT) * 100}%"
      >
        <p class="font-medium">{longDay(pointed.date.getTime())}</p>
        {#each pointed.kinds as { type, count: n } (type)}
          <p class="mt-1 flex items-center gap-2 text-small text-muted">
            <span class="size-1.5 rounded-full bg-(--dot)" style:--dot={kindColor(type)}></span>
            <span class="flex-1">{nameOf(type)}</span>
            <span class="data text-ink">{count(n)}</span>
          </p>
        {:else}
          <p class="text-small text-muted">{t("Nothing on this day")}</p>
        {/each}
      </div>
    {/if}
  </div>
</div>
