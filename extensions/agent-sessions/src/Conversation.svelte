<script lang="ts">
  import type { Resource } from "@sowuu/sdk";
  import { Markdown, t } from "@sowuu/ui";
  import type { Attachment } from "svelte/attachments";
  import { readConversation } from "./conversation.ts";
  import Tools from "./Tools.svelte";

  const { resource }: { resource: Resource } = $props();
  const turns = $derived(readConversation(resource.body));
  const agent = $derived(
    { "claude-code": "Claude Code", codex: "Codex" }[String(resource.meta.agent)] ?? "Agent",
  );

  // Sessions can have thousands of turns, so the next ones are added shortly before they are seen.
  const STEP = 20;
  let shown = $state(STEP);
  const extend: Attachment = (element) => {
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) shown += STEP;
      },
      { rootMargin: "1600px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  };
</script>

{#each turns.slice(0, shown) as turn, i (i)}
  <section class={{ user: turn.speaker === "User" }}>
    <h2>{turn.speaker === "User" ? t("You") : agent}</h2>
    {#each turn.parts as part, n (n)}
      {#if part.type === "text"}
        <Markdown text={part.text} uri={resource.uri} />
      {:else}
        <Tools calls={part.calls} />
      {/if}
    {/each}
  </section>
{/each}
{#if shown < turns.length}
  {#key shown}<div {@attach extend}></div>{/key}
{/if}

<style>
  section {
    display: flex;
    flex-direction: column;
    gap: 12px;
    margin-bottom: 30px;
    content-visibility: auto;
    contain-intrinsic-size: auto 240px;
  }
  h2 {
    color: var(--faint);
    font-size: 12px;
    line-height: 17px;
  }
  .user {
    padding: 14px 20px 16px;
    border-radius: var(--radius-large);
    background: var(--sunken);
    box-shadow: inset 0 0 0 1px var(--line);
  }
  .user h2 {
    color: var(--accent);
  }
  .user {
    gap: 4px;
  }
</style>
