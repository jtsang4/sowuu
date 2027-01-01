<script lang="ts">
  import type { MarkedToken, Token } from "marked";
  import Code from "./Code.svelte";
  import { decode, type Extra, withoutHtml } from "./html.ts";
  import { isElsewhere, sourceOf } from "./images.ts";
  import Self from "./Tokens.svelte";

  /** `base` is where the images are, or null to leave them out. */
  const { tokens = [], base }: { tokens?: Token[]; base: string | null } = $props();
  const list = $derived(withoutHtml(tokens) as (MarkedToken | Extra)[]);

  const link = (href: string) => (/^(https?|mailto|sowuu):/i.test(href) ? href : undefined);
</script>

{#each list as token, i (i)}
  {#if token.type === "text"}
    {#if token.tokens}<Self tokens={token.tokens} {base} />{:else}{decode(token.text)}{/if}
  {:else if token.type === "paragraph"}
    <p><Self tokens={token.tokens} {base} /></p>
  {:else if token.type === "heading"}
    <svelte:element this={`h${Math.min(token.depth, 4)}`}>
      <Self tokens={token.tokens} {base} />
    </svelte:element>
  {:else if token.type === "code"}
    <Code text={token.text} language={token.lang} />
  {:else if token.type === "codespan"}
    <code>{token.text}</code>
  {:else if token.type === "strong"}
    <strong><Self tokens={token.tokens} {base} /></strong>
  {:else if token.type === "em"}
    <em><Self tokens={token.tokens} {base} /></em>
  {:else if token.type === "del"}
    <del><Self tokens={token.tokens} {base} /></del>
  {:else if token.type === "link"}
    <a href={link(decode(token.href))}><Self tokens={token.tokens} {base} /></a>
  {:else if token.type === "image"}
    {#if isElsewhere(token.href)}
      <span class="text-muted">[{decode(token.text) || token.href}]</span>
    {:else if base !== null}
      <img src={sourceOf(base, token.href)} alt={decode(token.text)} loading="lazy" />
    {/if}
  {:else if token.type === "list"}
    <svelte:element this={token.ordered ? "ol" : "ul"} start={token.start || undefined}>
      {#each token.items as item, n (n)}
        <li>
          {#if item.task}<input type="checkbox" checked={item.checked} disabled />{/if}
          <Self tokens={item.tokens} {base} />
        </li>
      {/each}
    </svelte:element>
  {:else if token.type === "blockquote"}
    <blockquote><Self tokens={token.tokens} {base} /></blockquote>
  {:else if token.type === "table"}
    <table>
      <thead>
        <tr>
          {#each token.header as cell, n (n)}
            <th style:text-align={cell.align}><Self tokens={cell.tokens} {base} /></th>
          {/each}
        </tr>
      </thead>
      <tbody>
        {#each token.rows as row, n (n)}
          <tr>
            {#each row as cell, c (c)}
              <td style:text-align={cell.align}><Self tokens={cell.tokens} {base} /></td>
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
      <svelte:element this={token.name}><Self tokens={token.tokens} {base} /></svelte:element>
    {:else if token.name === "br" || token.name === "hr"}
      <svelte:element this={token.name} />
    {/if}
  {/if}
{/each}
