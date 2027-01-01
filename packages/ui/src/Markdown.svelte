<!--
  Markdown without `innerHTML`: every token becomes an element, also those of the HTML in the text.
  Images load only from the resource itself. The app opens links, wherever they are.
-->
<script lang="ts">
  import type { MarkdownSource } from "@sowuu/sdk/ui";
  import Button from "./Button.svelte";
  import { linkDefinitions } from "./html.ts";
  import { count, t } from "./i18n.svelte.ts";
  import { tokensOf } from "./images.ts";
  import Tokens from "./Tokens.svelte";

  interface Props extends MarkdownSource {
    text: string;
    /** The caller controls how much to show, for example before offering an action. */
    complete?: boolean;
    /** The caller shows the pictures separately, with imagesIn. */
    onlyText?: boolean;
  }
  const { text, complete = false, onlyText = false, ...source }: Props = $props();

  const FIRST = 40_000;
  let all = $state(false);
  const cut = $derived.by(() => {
    if (complete || all || text.length <= FIRST) return text.length;
    return Math.max(text.lastIndexOf("\n", FIRST), FIRST / 2);
  });
  const shown = $derived(
    cut < text.length ? `${text.slice(0, cut)}\n\n${linkDefinitions(text.slice(cut))}` : text,
  );
  const tokens = $derived(tokensOf(shown, source));
</script>

<div class="prose">
  <Tokens {tokens} {source} {onlyText} />
  {#if cut < text.length}
    <Button onclick={() => (all = true)}>
      {t("Show the rest ({n} characters)", { n: count(text.length - cut) })}
    </Button>
  {/if}
</div>
