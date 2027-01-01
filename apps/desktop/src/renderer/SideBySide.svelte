<!-- Two texts beside each other, around the lines that differ. -->
<script lang="ts">
  import { hunksOf } from "@sowuu/core/lines";
  import { changedLines } from "./lines.ts";
  import type { Snippet } from "svelte";

  interface Side {
    title: string;
    text: string;
  }
  interface Props {
    sides: [Side, Side];
    /** What can be done with a side, beneath it. */
    action?: Snippet<[side: number]>;
  }
  const { sides, action }: Props = $props();

  const lines = $derived(changedLines(hunksOf(sides[0].text, sides[1].text)));
</script>

<div class="mt-3.5 grid grid-cols-2 gap-3">
  {#each sides as { title }, side (side)}
    <div class="flex min-w-0 flex-col">
      <p class="mb-1 text-small text-muted">{title}</p>
      <pre
        class="max-h-72 flex-1 overflow-auto rounded-lg bg-paper py-2 font-mono text-small leading-relaxed whitespace-pre-wrap shadow-[inset_0_0_0_1px_var(--line)] select-text"
      >{#each lines.filter((line) => line.mark !== (side ? "removed" : "new")) as line, i (i)}<span
            class={["block min-h-[1lh] px-3", (line.mark === "removed" || line.mark === "new") && "bg-accent-fill/14"]}
            >{line.text}</span
          >{/each}</pre>
      {#if action}<div class="mt-2.5">{@render action(side)}</div>{/if}
    </div>
  {/each}
</div>
