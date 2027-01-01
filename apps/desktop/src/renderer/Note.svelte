<script lang="ts">
  import { ago, type FindLink, Markdown } from "@sowuu/ui";
  import { live } from "./core.svelte.ts";

  interface Props {
    uri: string;
    revision: string;
    file: string;
    links: FindLink;
    authored: boolean;
  }
  const { uri, revision, file, links, authored }: Props = $props();
  const content = live("readRevision", () => ({ uri, revision, file }));
  const note = $derived.by(() => {
    if (!content.data) return null;
    const [, head = "", body = content.data] =
      /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(content.data) ?? [];
    const field = (name: string) => new RegExp(`^${name}: "?(.*?)"?$`, "m").exec(head)?.[1];
    return { author: field("author"), time: Date.parse(field("time") ?? ""), body };
  });
</script>

{#if note}
  <div class="rounded-xl bg-sunken px-4 py-3 shadow-[inset_0_0_0_1px_var(--line)]">
    <p class="mb-1 flex items-center gap-2 text-small text-faint">
      {#if note.author}<span class="data text-muted">{note.author}</span>{/if}
      {#if !Number.isNaN(note.time)}{ago(note.time)}{/if}
    </p>
    <Markdown {authored} text={note.body} {uri} {links} />
  </div>
{/if}
