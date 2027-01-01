<!-- What Sowuu cannot settle alone. -->
<script lang="ts">
  import { Button, Glyph, Row, Rows } from "@sowuu/ui";
  import type { Unsettled } from "./troubles.ts";

  const { items }: { items: Unsettled[] } = $props();
</script>

<Rows>
  {#each items as { id, title, detail, type, action } (id)}
    <Row {title} {detail}>
      {#snippet icon()}
        {#if type}<Glyph kind={type} />{:else}<span class="dot"></span>{/if}
      {/snippet}
      {#if action}<Button onclick={action.run}>{action.label}</Button>{/if}
    </Row>
  {/each}
</Rows>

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
