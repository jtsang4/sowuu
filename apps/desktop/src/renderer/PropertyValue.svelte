<script lang="ts">
  import { linkPath } from "@sowuu/core/names";

  import type { Json } from "@sowuu/sdk";
  import { fullDate, longDay, parseDate, t } from "@sowuu/ui";
  import { live } from "./core.svelte.ts";
  import Self from "./PropertyValue.svelte";

  const { value }: { value: Json } = $props();
  const text = $derived(typeof value === "string" ? value : JSON.stringify(value));
  const date = $derived.by(() => {
    const parsed = parseDate(value);
    // `4711-08` can be the number of an order. A month or a year reads well as it was written.
    if (!parsed || parsed.precision === "month" || parsed.precision === "year") return null;
    return (parsed.hasTime ? fullDate : longDay)(parsed.start);
  });
  const linked = live("read", () => (text.startsWith("sowuu://") ? { uri: text } : null));
  /** What it was called, if somebody deleted it. */
  const deleted = live("deleted", () =>
    linked.data === null ? { prefix: linkPath(text) ?? text, limit: 1 } : null,
  );
  const gone = $derived(
    linked.data === null ? deleted.data?.items.find(({ uri }) => uri === text) : undefined,
  );
</script>

{#if Array.isArray(value)}
  {#each value as item, i (i)}
    {#if i > 0}<span class="text-faint">·</span>{/if}
    <Self value={item} />
  {/each}
{:else if typeof value === "boolean"}
  {value ? t("Yes") : t("No")}
{:else if gone}
  {gone.title}<span class="text-faint">· {t("Deleted")}</span>
{:else if text.startsWith("sowuu://")}
  <a href={text} class="text-accent hover:underline">{linked.data?.title ?? text}</a>
{:else if /^https?:\/\//i.test(text)}
  <a href={text} class="truncate font-mono text-small text-accent hover:underline" title={text}>
    {text}
  </a>
{:else if date}
  {date}
{:else if /[\\/]/.test(text)}
  <span class="truncate font-mono text-small" title={text}>
    {text.replace(/^(\/Users|\/home|[A-Z]:\\Users)[\\/][^\\/]+/, "~")}
  </span>
{:else}
  {t(text)}
{/if}
