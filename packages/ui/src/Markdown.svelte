<!--
  Markdown without `innerHTML`: every token becomes an element, and raw HTML in the text is shown
  as text. Images load only from the resource itself. The app opens links, wherever they are.
-->
<script lang="ts">
  import { marked } from "marked";
  import Button from "./Button.svelte";
  import { count, t } from "./i18n.svelte.ts";
  import Tokens from "./Tokens.svelte";

  interface Props {
    text: string;
    /** Address of the resource, for its images. */
    uri: string;
  }
  const { text, uri }: Props = $props();

  const FIRST = 40_000;
  let all = $state(false);
  const cut = $derived.by(() => {
    if (all || text.length <= FIRST) return text.length;
    return Math.max(text.lastIndexOf("\n", FIRST), FIRST / 2);
  });
  const tokens = $derived(marked.lexer(text.slice(0, cut), { gfm: true }));
  const base = $derived(uri.replace("sowuu://", "sowuu-file://"));
</script>

<div class="prose">
  <Tokens {tokens} {base} />
  {#if cut < text.length}
    <Button onclick={() => (all = true)}>
      {t("Show the rest ({n} characters)", { n: count(text.length - cut) })}
    </Button>
  {/if}
</div>
