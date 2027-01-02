<script lang="ts">
  import type { MarkedToken, Token } from "marked";
  import Code from "./Code.svelte";
  import { decode, type Extra, withoutHtml } from "./html.ts";
  import Lead from "./Lead.svelte";
  import type { MarkdownSource } from "@sowuu/sdk/ui";
  import { isPicture, pictureOf } from "./images.ts";
  import type { NameLink } from "./links.ts";
  import Self from "./Tokens.svelte";

  interface Props {
    tokens?: Token[];
    source?: MarkdownSource & { inLink?: boolean };
    onlyText?: boolean;
  }
  const { tokens = [], source, onlyText }: Props = $props();
  const list = $derived(withoutHtml(tokens) as (MarkedToken | Extra | NameLink)[]);

  /** A picture in the label still has to load. The label cannot start another link. */
  const label = $derived(source && { ...source, inLink: true });
  const link = (href: string) =>
    href.startsWith("sowuu://") || (source?.authored && /^(https?|mailto):/i.test(href));
</script>

{#each list as token, i (i)}
  {#if token.type === "text"}
    {#if token.tokens}
      <Self tokens={token.tokens} {source} {onlyText} />
    {:else}
      {decode(token.text)}
    {/if}
  {:else if token.type === "paragraph"}
    <p><Self tokens={token.tokens} {source} {onlyText} /></p>
  {:else if token.type === "heading"}
    <svelte:element this={`h${Math.min(token.depth, 4)}`}>
      <Self tokens={token.tokens} {source} {onlyText} />
    </svelte:element>
  {:else if token.type === "code"}
    <Code text={token.text} language={token.lang} />
  {:else if token.type === "codespan"}
    <code>{token.text}</code>
  {:else if token.type === "strong"}
    <strong><Self tokens={token.tokens} {source} {onlyText} /></strong>
  {:else if token.type === "em"}
    <em><Self tokens={token.tokens} {source} {onlyText} /></em>
  {:else if token.type === "del"}
    <del><Self tokens={token.tokens} {source} {onlyText} /></del>
  {:else if token.type === "link"}
    {const href = $derived(decode(token.href))}
    {const places = $derived(!source?.inLink && source?.links?.(href, "path"))}
    {#if places}
      <Lead {places}><Self tokens={token.tokens} source={label} {onlyText} /></Lead>
    {:else if !source?.inLink && link(href)}
      <a {href}><Self tokens={token.tokens} source={label} {onlyText} /></a>
    {:else}
      <Self tokens={token.tokens} {source} {onlyText} />
    {/if}
  {:else if isPicture(token)}
    {const { src, alt, places } = $derived(pictureOf(token, source))}
    {#if src}
      {#if !onlyText}<img {src} {alt} loading="lazy" />{/if}
    {:else if places}
      <span data-missing-picture>
        {#if source?.inLink}{alt}{:else}<Lead {places}>{alt}</Lead>{/if}
      </span>
    {:else}
      <span class="text-muted">[{alt}]</span>
    {/if}
  {:else if token.type === "name"}
    {const places = $derived(!source?.inLink && source?.links?.(decode(token.target), "name"))}
    {#if places}
      <Lead {places}>{decode(token.text)}</Lead>
    {:else}
      {token.raw}
    {/if}
  {:else if token.type === "list"}
    <svelte:element this={token.ordered ? "ol" : "ul"} start={token.start || undefined}>
      {#each token.items as item, n (n)}
        <li>
          {#if item.task}<input type="checkbox" checked={item.checked} disabled />{/if}
          <Self tokens={item.tokens} {source} {onlyText} />
        </li>
      {/each}
    </svelte:element>
  {:else if token.type === "blockquote"}
    <blockquote><Self tokens={token.tokens} {source} {onlyText} /></blockquote>
  {:else if token.type === "table"}
    <table>
      <thead>
        <tr>
          {#each token.header as cell, n (n)}
            <th style:text-align={cell.align}><Self tokens={cell.tokens} {source} {onlyText} /></th>
          {/each}
        </tr>
      </thead>
      <tbody>
        {#each token.rows as row, n (n)}
          <tr>
            {#each row as cell, c (c)}
              <td style:text-align={cell.align}>
                <Self tokens={cell.tokens} {source} {onlyText} />
              </td>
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
        <Self tokens={token.tokens} {source} {onlyText} />
      </svelte:element>
    {:else if token.name === "br" || token.name === "hr"}
      <svelte:element this={token.name} />
    {/if}
  {/if}
{/each}
