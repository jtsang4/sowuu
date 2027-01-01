<!-- One file in the two versions of a conflict. -->
<script lang="ts">
  import type { Snippet } from "svelte";
  import { isImage } from "@sowuu/ui";
  import { live } from "./core.svelte.ts";
  import SideBySide from "./SideBySide.svelte";

  interface Props {
    uri: string;
    revision: string;
    conflict: string;
    file: string;
    showFile?: boolean;
    titles: [current: string, other: string];
    action?: Snippet<[side: number]>;
  }
  const { uri, revision, conflict, file, showFile = false, titles, action }: Props = $props();
  const current = live("readRevision", () => ({ uri, revision, file }));
  const other = live("readConflict", () => ({ uri, conflict, file }));
  const readable = $derived(
    current.data != null &&
      other.data != null &&
      !isImage(file) &&
      !current.data.includes("\0") &&
      !other.data.includes("\0"),
  );
</script>

{#if readable}
  {#if showFile}
    <p class="mt-3 font-mono text-small text-muted wrap-anywhere">{file}</p>
  {/if}
  <SideBySide
    sides={[
      { title: titles[0], text: current.data ?? "" },
      { title: titles[1], text: other.data ?? "" },
    ]}
    {action}
  />
{:else}
  <p class="mt-3 font-mono text-small">{file}</p>
  {#if action}
    <div class="mt-2.5 flex flex-wrap gap-2">{@render action(0)}{@render action(1)}</div>
  {/if}
{/if}
