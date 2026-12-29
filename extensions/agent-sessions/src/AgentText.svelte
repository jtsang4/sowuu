<!-- What one agent said. The text before stays while a newer one is read. -->
<script lang="ts">
  import type { Resource } from "@sowuu/sdk";
  import type { UiHost } from "@sowuu/sdk/ui";
  import { t } from "@sowuu/ui";
  import { withAgents } from "./agents.ts";
  import Turns from "./Turns.svelte";

  const { file, resource, host }: { file: string; resource: Resource; host: UiHost } = $props();
  const { uri, revision } = $derived(resource);
  /** Null if it is not on this device, and undefined until that is known. */
  let text = $state<string | null>();
  $effect(() => {
    let isCurrent = true;
    host.readFile({ uri, revision }, file).then(
      (content) => isCurrent && (text = content && withAgents.said(content)),
      () => isCurrent && (text ??= null),
    );
    return () => (isCurrent = false);
  });
</script>

{#if text}
  <Turns {text} {uri} names={{ User: t("Task"), Assistant: t("Agent") }} />
{:else if text === null}
  <p>{t("Its text is not on this device")}</p>
{/if}

<style>
  p {
    padding-bottom: 8px;
    color: var(--muted);
  }
</style>
