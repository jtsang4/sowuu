<script lang="ts">
  import type { MarkedToken, Token } from "marked";
  import Code from "./Code.svelte";
  import { decode, type Extra, withoutHtml } from "./html.ts";
  import Lead from "./Lead.svelte";
  import { type FindLink, imageSource, isImage, type NameLink, type Place } from "./links.ts";
  import Self from "./Tokens.svelte";

  interface Props {
    tokens?: Token[];
    base?: string;
    links?: FindLink;
  }
  const { tokens = [], base, links }: Props = $props();
  const list = $derived(withoutHtml(tokens) as (MarkedToken | Extra | NameLink)[]);

  const link = (href: string) =>
    href.startsWith("sowuu://") || (base && /^(https?|mailto):/i.test(href));
</script>

{#snippet picture(places: Place[], alt: string)}
  {const one = $derived(places.length === 1 ? places[0] : undefined)}
  {#if base && one && one.href.startsWith(`${base}/`) && isImage(one.label)}
    <img src={imageSource(base, one.label)} {alt} loading="lazy" />
  {:else}
    <Lead {places}>{alt}</Lead>
  {/if}
{/snippet}

{#each list as token, i (i)}
  {#if token.type === "text"}
    {#if token.tokens}<Self tokens={token.tokens} {base} {links} />{:else}{decode(token.text)}{/if}
  {:else if token.type === "paragraph"}
    <p><Self tokens={token.tokens} {base} {links} /></p>
  {:else if token.type === "heading"}
    <svelte:element this={`h${Math.min(token.depth, 4)}`}>
      <Self tokens={token.tokens} {base} {links} />
    </svelte:element>
  {:else if token.type === "code"}
    <Code text={token.text} language={token.lang} />
  {:else if token.type === "codespan"}
    <code>{token.text}</code>
  {:else if token.type === "strong"}
    <strong><Self tokens={token.tokens} {base} {links} /></strong>
  {:else if token.type === "em"}
    <em><Self tokens={token.tokens} {base} {links} /></em>
  {:else if token.type === "del"}
    <del><Self tokens={token.tokens} {base} {links} /></del>
  {:else if token.type === "link"}
    {const href = $derived(decode(token.href))}
    {const places = $derived(links?.(href, "path"))}
    {#if places}
      <Lead {places}><Self tokens={token.tokens} /></Lead>
    {:else if link(href)}
      <a {href}><Self tokens={token.tokens} /></a>
    {:else}
      <Self tokens={token.tokens} />
    {/if}
  {:else if token.type === "name"}
    {const places = $derived(links?.(decode(token.target), "name"))}
    {#if !places}
      {token.raw}
    {:else if token.embed && places[0] && isImage(token.target)}
      {@render picture(places, token.target)}
    {:else}
      <Lead {places}>{decode(token.text)}</Lead>
    {/if}
  {:else if token.type === "image"}
    {const places = $derived(links?.(decode(token.href), "path"))}
    {#if places}
      {@render picture(places, decode(token.text) || token.href)}
    {:else}
      <span class="text-muted">[{decode(token.text) || token.href}]</span>
    {/if}
  {:else if token.type === "list"}
    <svelte:element this={token.ordered ? "ol" : "ul"} start={token.start || undefined}>
      {#each token.items as item, n (n)}
        <li>
          {#if item.task}<input type="checkbox" checked={item.checked} disabled />{/if}
          <Self tokens={item.tokens} {base} {links} />
        </li>
      {/each}
    </svelte:element>
  {:else if token.type === "blockquote"}
    <blockquote><Self tokens={token.tokens} {base} {links} /></blockquote>
  {:else if token.type === "table"}
    <table>
      <thead>
        <tr>
          {#each token.header as cell, n (n)}
            <th style:text-align={cell.align}><Self tokens={cell.tokens} {base} {links} /></th>
          {/each}
        </tr>
      </thead>
      <tbody>
        {#each token.rows as row, n (n)}
          <tr>
            {#each row as cell, c (c)}
              <td style:text-align={cell.align}><Self tokens={cell.tokens} {base} {links} /></td>
            {/each}
          </tr>
        {/each}
      </tbody>
    </table>
  {:else if token.type === "hr"}
    <hr />
  {:else if token.type === "br"}
    <br />
  {:else if token.type === "escape"}
    {token.text}
  {:else if token.type === "plain"}
    {token.text}
  {:else if token.type === "element"}
    {#if token.tokens.length > 0}
      <svelte:element this={token.name}>
        <Self tokens={token.tokens} {base} {links} />
      </svelte:element>
    {:else if token.name === "br" || token.name === "hr"}
      <svelte:element this={token.name} />
    {/if}
  {/if}
{/each}
