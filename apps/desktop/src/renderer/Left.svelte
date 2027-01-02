<!-- Since when nobody has gone on from what the person decided, and what would help. -->
<script lang="ts">
  import type { Left } from "@sowuu/core/core";
  import { t } from "@sowuu/ui";
  import { moment } from "./moments.ts";

  const { left }: { left: Left } = $props();
  const device = $derived(left.device ?? t("this computer"));
  const why = $derived(
    left.why &&
      {
        off: t("Automatic work is not turned on for {device}.", { device }),
        paused: t("Automatic work is paused."),
        away: t("{device} can’t be reached.", { device }),
        failed: t("Automatic work failed on {device}.", { device }),
      }[left.why],
  );
</script>

<span class="block text-small text-warn">
  {t("Nobody has gone on since {time}.", { time: moment(left.since) })}
  {why}
  {#if !left.by}{t("You can also ask an agent to go on.")}{/if}
</span>
