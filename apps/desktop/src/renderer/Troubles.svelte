<!-- What Sowuu cannot settle alone. -->
<script lang="ts">
  import { Button, Glyph, Row, Rows, t } from "@sowuu/ui";
  import SaveFolder from "./SaveFolder.svelte";
  import type { Unsettled } from "./troubles.ts";

  const { items }: { items: Unsettled[] } = $props();
  let saving = $state<string | null>(null);
</script>

<Rows>
  {#each items as { id, title, detail, type, folder, action } (id)}
    <Row {title} {detail}>
      {#snippet icon()}
        {#if type}<Glyph kind={type} />{:else}<span class="dot"></span>{/if}
      {/snippet}
      {#if folder}
        <Button onclick={() => (saving = folder)}>{t("Save this folder…")}</Button>
      {/if}
      {#if action}<Button onclick={action.run}>{action.label}</Button>{/if}
    </Row>
  {/each}
</Rows>

{#if saving}<SaveFolder folder={saving} onclose={() => (saving = null)} />{/if}

<style>
  .dot {
    display: block;
    width: 7px;
    height: 7px;
    margin: 0 4.5px;
    border-radius: 50%;
    background: var(--warn);
  }
</style>
