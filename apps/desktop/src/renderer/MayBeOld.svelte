<!-- Sources whose content here may be old, and why. What they brought in says the same on its page. -->
<script lang="ts">
  import type { Need } from "@sowuu/core/core";
  import { shortDate, t } from "@sowuu/ui";
  import { nameOf, staleness } from "./troubles.ts";

  const {
    sources,
    stale = [],
    class: className,
  }: { sources: Need[]; stale?: Need[]; class?: string } = $props();
  const textOf = (source: Need) => {
    const { device } = source;
    const name = nameOf(source);
    return [device === null ? name : t("{name} on {device}", { name, device }), staleness(source)];
  };
  const labelOf = ({ title, values = [] }: Need) =>
    values.length > 0 ? values.join(" · ") : t(title);
  const staleLine = $derived.by(() => {
    if (stale.length === 0) return null;
    const names = [...new Set(stale.map(labelOf))];
    const times = stale.flatMap(({ since }) => (since === undefined ? [] : [since]));
    const time = times.length > 0 ? shortDate(Math.min(...times)) : null;
    if (names.length === 1) {
      return time
        ? t("{name} hasn’t updated since {time}.", { name: names[0]!, time })
        : t("{name} hasn’t updated yet.", { name: names[0]! });
    }
    const list = t("{first} and {last}", {
      first: names.slice(0, -1).join(t(", ")),
      last: names.at(-1)!,
    });
    return time
      ? t("{names} haven’t updated since {time}.", { names: list, time })
      : t("{names} haven’t updated yet.", { names: list });
  });
</script>

{#if staleLine}
  <p class={["mt-2 text-muted select-text", className]}>{staleLine}</p>
{/if}
{#each sources as source (`${source.id} ${source.device}`)}
  <p class={["mt-2 text-muted select-text", className]}>{textOf(source).join(" · ")}</p>
{/each}
