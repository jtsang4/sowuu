<!--
  Markdown without `innerHTML`: every token becomes an element, also those of the HTML in the text.
  Images load only from the resource itself. The app opens links, wherever they are.
-->
<script lang="ts">
  import { marked } from "marked";
  import Button from "./Button.svelte";
  import { linkDefinitions } from "./html.ts";
  import { count, t } from "./i18n.svelte.ts";
  import { type FindLink, lexWithNames } from "./links.ts";
  import Tokens from "./Tokens.svelte";

  interface Props {
    text: string;
    /** The caller controls how much to show, for example before offering an action. */
    complete?: boolean;
    /** The user wrote it. Web links can open and images can appear in the text. */
    authored?: boolean;
    /** Address of the resource, for its images. */
    uri: string;
    /** Makes links of `[[name]]` and of paths, also those of images. Without it, both are only text. */
    links?: FindLink;
  }
  const { text, uri, links, authored = false, complete = false }: Props = $props();

  const FIRST = 40_000;
  let all = $state(false);
  const cut = $derived.by(() => {
    if (complete || all || text.length <= FIRST) return text.length;
    return Math.max(text.lastIndexOf("\n", FIRST), FIRST / 2);
  });
  const shown = $derived(
    cut < text.length ? `${text.slice(0, cut)}\n\n${linkDefinitions(text.slice(cut))}` : text,
  );
  const tokens = $derived(links ? lexWithNames(shown) : marked.lexer(shown, { gfm: true }));
</script>

<div class="prose">
  <Tokens {tokens} base={authored ? uri : undefined} {links} />
  {#if cut < text.length}
    <Button onclick={() => (all = true)}>
      {t("Show the rest ({n} characters)", { n: count(text.length - cut) })}
    </Button>
  {/if}
</div>
