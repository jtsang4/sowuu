<!--
  Markdown without `innerHTML`: every token becomes an element, also those of the HTML in the text.
  Images load only from the resource itself. The app opens links, wherever they are.
-->
<script lang="ts">
  import { marked } from "marked";
  import Button from "./Button.svelte";
  import { linkDefinitions } from "./html.ts";
  import { baseOf } from "./images.ts";
  import { count, t } from "./i18n.svelte.ts";
  import Tokens from "./Tokens.svelte";

  interface Props {
    text: string;
    /** The caller controls how much to show, for example before offering an action. */
    complete?: boolean;
    /** Address of the resource, for its images. */
    uri: string;
    /** Leaves out its images, for a caller that shows them in another place with `imagesIn`. */
    onlyText?: boolean;
  }
  const { text, uri, complete = false, onlyText = false }: Props = $props();

  const FIRST = 40_000;
  let all = $state(false);
  const cut = $derived.by(() => {
    if (complete || all || text.length <= FIRST) return text.length;
    return Math.max(text.lastIndexOf("\n", FIRST), FIRST / 2);
  });
  const shown = $derived(
    cut < text.length ? `${text.slice(0, cut)}\n\n${linkDefinitions(text.slice(cut))}` : text,
  );
  const tokens = $derived(marked.lexer(shown, { gfm: true }));
  const base = $derived(onlyText ? null : baseOf(uri));
</script>

<div class="prose">
  <Tokens {tokens} {base} />
  {#if cut < text.length}
    <Button onclick={() => (all = true)}>
      {t("Show the rest ({n} characters)", { n: count(text.length - cut) })}
    </Button>
  {/if}
</div>
