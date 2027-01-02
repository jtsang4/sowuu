<!-- When something ends or has ended, in the color of a warning on its last day. -->
<script lang="ts">
  import type { OverviewItem } from "@sowuu/core/core";
  import { now, t } from "@sowuu/ui";
  import { end } from "./moments.ts";

  const { date }: { date: NonNullable<OverviewItem["date"]> } = $props();
  const isSoon = $derived(date.end - now() < 24 * 3_600_000);
</script>

<span class={isSoon ? "font-medium text-warn" : undefined}>
  {date.isOverdue
    ? t("Overdue since {time}", { time: end(date) })
    : date.end <= now()
      ? t("Ended {time}", { time: end(date) })
      : t("Until {time}", { time: end(date) })}
</span>
