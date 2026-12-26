<script lang="ts">
  import { highlight } from "./highlight.ts";
  import { t } from "./i18n.svelte.ts";

  const { text, language = "" }: { text: string; language?: string } = $props();
  const tokens = $derived(highlight(text, language));
  let copied = $state(false);

  async function copy() {
    await navigator.clipboard.writeText(text);
    copied = true;
    setTimeout(() => (copied = false), 1500);
  }
</script>

<div class="code">
  <pre><code
      >{#each tokens as { text: part, kind }, i (i)}{#if kind}<span class={kind}>{part}</span
          >{:else}{part}{/if}{/each}</code
    ></pre>
  <button type="button" onclick={copy}>{copied ? t("Copied") : t("Copy")}</button>
</div>

<style>
  .code {
    position: relative;
  }
  button {
    position: absolute;
    top: 7px;
    right: 7px;
    padding: 2px 9px;
    border-radius: 6px;
    background: var(--raised);
    box-shadow: var(--shadow-1);
    color: var(--muted);
    font-size: 11px;
    line-height: 18px;
    opacity: 0;
    transition: opacity var(--quick);
  }
  .code:hover button,
  button:focus-visible {
    opacity: 1;
  }
  button:hover {
    color: var(--ink);
  }
  .comment {
    color: var(--faint);
  }
  .string,
  .added {
    color: var(--ok);
  }
  .number {
    color: var(--warn);
  }
  .keyword {
    color: var(--accent);
  }
  .removed {
    color: var(--danger);
  }
</style>
