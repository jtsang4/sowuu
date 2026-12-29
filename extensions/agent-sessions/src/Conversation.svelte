<script lang="ts">
  import type { Resource } from "@sowuu/sdk";
  import type { UiHost } from "@sowuu/sdk/ui";
  import { t } from "@sowuu/ui";
  import Agents from "./Agents.svelte";
  import { withAgents } from "./agents.ts";
  import Turns from "./Turns.svelte";

  const { resource, host }: { resource: Resource; host: UiHost } = $props();
  const conversation = $derived(withAgents.read(resource.body));
  const names = $derived({
    User: t("You"),
    Assistant:
      { "claude-code": "Claude Code", codex: "Codex" }[String(resource.meta.agent)] ?? "Agent",
  });
</script>

{#if conversation.agents.length > 0}
  <Agents agents={conversation.agents} {resource} {host} />
{/if}
<Turns text={conversation.text} uri={resource.uri} {names} hasRail />
