<!-- What the person said, and what came of it. -->
<script lang="ts">
  import { ago, Markdown, t } from "@sowuu/ui";
  import { ANSWER } from "./answer.ts";
  import type { Said } from "./answer.ts";

  const { list, uri }: { list: Said[]; uri: string } = $props();
</script>

<ol>
  {#each list as { file, text, time } (file)}
    {const moment = $derived(Date.parse(time))}
    <li class={{ answer: ANSWER.test(file) }}>
      <p>
        {ANSWER.test(file) ? t("Your answer") : t("What came of it")}
        {#if !Number.isNaN(moment)}<time datetime={time}>{ago(moment)}</time>{/if}
      </p>
      <Markdown {text} {uri} />
    </li>
  {/each}
</ol>

<style>
  ol {
    display: grid;
    gap: 10px;
  }
  li {
    padding-left: 12px;
    border-left: 2px solid var(--line-strong);
  }
  .answer {
    border-color: var(--accent);
  }
  p {
    color: var(--muted);
    font-size: 12px;
    line-height: 17px;
  }
  time {
    margin-left: 6px;
    color: var(--faint);
  }
</style>
