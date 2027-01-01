<script lang="ts">
  import type { Resource } from "@sowuu/sdk";
  import type { UiHost } from "@sowuu/sdk/ui";
  import { Button, t } from "@sowuu/ui";
  import Agents from "./Agents.svelte";
  import { withAgents } from "./agents.ts";
  import { commandFor, known } from "./known.ts";
  import Turns from "./Turns.svelte";

  const { resource, host }: { resource: Resource; host: UiHost } = $props();
  const conversation = $derived(withAgents.read(resource.body));
  const names = $derived({
    User: t("You"),
    Assistant: known(resource.meta.agent)?.title ?? "Agent",
  });
  const command = $derived(commandFor(resource.uri, resource.meta));

  async function copy(text: string) {
    await navigator.clipboard.writeText(text);
    host.toast("Command copied. It works on the device where the conversation took place.");
  }
</script>

{#if command}
  <div class="continue">
    <Button title={command} onclick={() => copy(command)}>
      {t("Copy the command to continue")}
    </Button>
  </div>
{/if}
{#if resource.meta.partial}
  <p class="lost">
    {t("Only what you typed is left of this conversation. What the agent said and did is gone.")}
  </p>
{/if}
{#if conversation.agents.length > 0}
  <Agents agents={conversation.agents} {resource} {host} />
{/if}
<Turns text={conversation.text} uri={resource.uri} {names} hasRail />

<style>
  .continue {
    margin: -12px 0 20px;
  }
  .lost {
    margin: -12px 0 20px;
    color: var(--muted);
  }
</style>
