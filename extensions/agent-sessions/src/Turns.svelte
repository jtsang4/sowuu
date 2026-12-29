<!-- What was said, turn by turn. The user of an agent is the one that started it. -->
<script lang="ts">
  import { Markdown, t } from "@sowuu/ui";
  import { tick } from "svelte";
  import type { Attachment } from "svelte/attachments";
  import { readConversation } from "./conversation.ts";
  import Rail from "./Rail.svelte";
  import Tools from "./Tools.svelte";

  interface Props {
    text: string;
    uri: string;
    /** What the two sides are called. */
    names: { User: string; Assistant: string };
    hasRail?: boolean;
  }
  const { text, uri, names, hasRail = false }: Props = $props();
  const turns = $derived(readConversation(text));
  const prompts = $derived(
    turns.flatMap(({ speaker, parts: [first] }, turn) =>
      speaker === "User" && first?.type === "text"
        ? [{ turn, text: first.text.slice(0, 120) }]
        : [],
    ),
  );

  // Sessions can have thousands of turns, so the next ones are added shortly before they are seen.
  const STEP = 6;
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

  let reading = $state(0);
  const current = $derived(prompts.findLastIndex(({ turn }) => turn <= reading));
  let list: HTMLElement;
  /** Follows which turn is at the upper part of the window. */
  const follow =
    (turn: number): Attachment =>
    (element) => {
      const observer = new IntersectionObserver(
        ([entry]) => {
          if (entry?.isIntersecting) reading = turn;
        },
        { rootMargin: "-20% 0px -79% 0px" },
      );
      observer.observe(element);
      return () => observer.disconnect();
    };
  async function goTo(turn: number) {
    shown = Math.max(shown, turn + STEP);
    await tick();
    list.querySelector(`[data-turn="${turn}"]`)?.scrollIntoView({ block: "start" });
  }
</script>

<div bind:this={list}>
  {#if hasRail && prompts.length > 2}
    <Rail {prompts} {current} label={t("Your messages")} onchoose={goTo} />
  {/if}
  {#each turns.slice(0, shown) as turn, i (i)}
    <section class={{ user: turn.speaker === "User" }} data-turn={i} {@attach follow(i)}>
      <h2>{names[turn.speaker]}</h2>
      {#each turn.parts as part, n (n)}
        {#if part.type === "text"}
          <Markdown text={part.text} {uri} />
        {:else}
          <Tools calls={part.calls} />
        {/if}
      {/each}
    </section>
  {/each}
  {#if shown < turns.length}
    {#key shown}<div {@attach extend}></div>{/key}
  {/if}
</div>

<style>
  section {
    display: flex;
    flex-direction: column;
    gap: 12px;
    margin-bottom: 30px;
    scroll-margin-top: 72px;
    content-visibility: auto;
    contain-intrinsic-size: auto 240px;
  }
  h2 {
    color: var(--faint);
    font-size: 12px;
    line-height: 17px;
  }
  .user {
    gap: 4px;
    padding: 14px 20px 16px;
    border-radius: var(--radius-large);
    background: var(--sunken);
    box-shadow: inset 0 0 0 1px var(--line);
  }
  .user h2 {
    color: var(--accent);
  }
</style>
