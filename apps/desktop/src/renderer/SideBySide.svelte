<!-- Two texts beside each other, around the lines that differ. -->
<script lang="ts">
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

  interface Line {
    text: string;
    changed: boolean;
  }
  /** Two lines around each difference are enough. `…` stands for what is left out. */
  function around(text: string, reference: string): Line[] {
    const shared = new Set(reference.split("\n"));
    const lines = text.split("\n").map((line) => ({ text: line, changed: !shared.has(line) }));
    const shown = lines.map((_, i) =>
      lines.slice(Math.max(0, i - 2), i + 3).some(({ changed }) => changed),
    );
    return lines.flatMap((line, i) => {
      if (shown[i]) return [line];
      return i === 0 || shown[i - 1] ? [{ text: "…", changed: false }] : [];
    });
  }
</script>

<div class="mt-3.5 grid grid-cols-2 gap-3">
  {#each sides as { title, text }, side (side)}
    <div class="flex min-w-0 flex-col">
      <p class="mb-1 text-small text-muted">{title}</p>
      <pre
        class="max-h-72 flex-1 overflow-auto rounded-lg bg-paper py-2 font-mono text-small leading-relaxed whitespace-pre-wrap shadow-[inset_0_0_0_1px_var(--line)] select-text"
      >{#each around(text, sides[1 - side]?.text ?? "") as line, i (i)}<span
            class={["block min-h-[1lh] px-3", line.changed && "bg-accent-fill/14"]}
            >{line.text}</span
          >{/each}</pre>
      {#if action}<div class="mt-2.5">{@render action(side)}</div>{/if}
    </div>
  {/each}
</div>
