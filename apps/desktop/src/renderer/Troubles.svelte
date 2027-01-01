<!-- What Sowuu cannot settle alone. -->
<script lang="ts">
  import type { ListedSubscription } from "@sowuu/core/core";
  import { Button, Glyph, Row, Rows, t } from "@sowuu/ui";
  import Approve from "./Approve.svelte";
  import { call, Task } from "./core.svelte.ts";
  import SaveFolder from "./SaveFolder.svelte";
  import { offerOf, type Unsettled } from "./troubles.ts";

  const { items }: { items: Unsettled[] } = $props();
  let saving = $state<string | null>(null);
  let approving = $state.raw<ListedSubscription | null>(null);
  const approve = new Task(async (id: string) => {
    const found = (await call("listSubscriptions")).find((s) => s.id === id);
    approving = found && offerOf(found) ? found : null;
  });
</script>

<Rows>
  {#each items as { id, title, detail, type, folder, action, approves, dismiss } (id)}
    <Row {title} {detail}>
      {#snippet icon()}
        {#if type}<Glyph kind={type} />{:else}<span class="dot"></span>{/if}
      {/snippet}
      {#if folder}
        <Button onclick={() => (saving = folder)}>{t("Save this folder…")}</Button>
      {/if}
      {#if approves}
        <Button onclick={() => approve.run(approves)}>{t("Approve…")}</Button>
      {:else if action}
        <Button onclick={action.run}>{action.label}</Button>
      {/if}
      {#if dismiss !== undefined}
        <Button kind="ghost" onclick={() => void call("dismissNotice", { id: dismiss })}>
          {t("Dismiss")}
        </Button>
      {/if}
    </Row>
  {/each}
</Rows>

{#if saving}<SaveFolder folder={saving} onclose={() => (saving = null)} />{/if}
{#if approving}<Approve item={approving} onclose={() => (approving = null)} />{/if}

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
