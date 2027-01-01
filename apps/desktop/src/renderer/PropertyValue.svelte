<script lang="ts">
  import type { Json } from "@sowuu/sdk";
  import { fullDate, longDay, parseIsoDate, t } from "@sowuu/ui";
  import { live } from "./core.svelte.ts";
  import Self from "./PropertyValue.svelte";

  const { value }: { value: Json } = $props();
  const text = $derived(typeof value === "string" ? value : JSON.stringify(value));
  const parsedDate = $derived(typeof value === "string" ? parseIsoDate(value) : null);
  const linked = live("read", () => (text.startsWith("sowuu://") ? { uri: text } : null));
  /** What it was called, if somebody deleted it. */
  const deleted = live("deleted", () =>
    linked.data === null ? { prefix: text.slice("sowuu://".length), limit: 1 } : null,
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
{:else if gone}
  {gone.title}<span class="text-faint">· {t("Deleted")}</span>
{:else if text.startsWith("sowuu://")}
  <a href={text} class="text-accent hover:underline">{linked.data?.title ?? text}</a>
{:else if parsedDate?.kind === "time"}
  {fullDate(parsedDate.ms)}
{:else if parsedDate?.kind === "day"}
  {longDay(parsedDate.ms)}
{:else if /[\\/]/.test(text)}
  <span class="truncate font-mono text-small" title={text}>
    {text.replace(/^(\/Users|\/home|[A-Z]:\\Users)[\\/][^\\/]+/, "~")}
  </span>
{:else}
  {t(text)}
{/if}
