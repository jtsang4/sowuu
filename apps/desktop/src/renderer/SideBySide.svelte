<!-- Two texts beside each other, around what differs. Below each other where there is little space. -->
<script lang="ts">
  import { differences } from "@sowuu/core/lines";
  import { Button, t } from "@sowuu/ui";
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
  let whole = $state(false);

  /** A paragraph is often one line, so a line is compared by its sentences. */
  const partsOf = (text: string) => text.split(/(?<=\n|[.!?]\s|[。！？])|(?=\n)/);

  interface Line {
    parts: { text: string; changed: boolean }[];
    /** Near a difference, also if the other text only has something more there. */
    near: boolean;
  }
  function linesOf(parts: string[], changes: [from: number, to: number][]): Line[] {
    const lines: Line[] = [{ parts: [], near: false }];
    const touched: number[] = [];
    for (const [i, text] of parts.entries()) {
      const isAt = ([from, to]: [number, number]) => i >= from && i < Math.max(to, from + 1);
      const changed = changes.some(([from, to]) => i >= from && i < to);
      lines.at(-1)!.parts.push({ text: text.replace(/\r?\n/, ""), changed });
      if (changes.some(isAt)) touched.push(lines.length - 1);
      if (text.endsWith("\n")) lines.push({ parts: [], near: false });
    }
    if (changes.some(([from]) => from === parts.length)) touched.push(lines.length - 1);
    for (const at of touched)
      for (const line of lines.slice(Math.max(0, at - 2), at + 3)) line.near = true;
    return lines;
  }
  const compared = $derived.by(() => {
    const [old, now] = [partsOf(sides[0].text), partsOf(sides[1].text)];
    const trimmed = (parts: string[]) => parts.map((part) => part.trim());
    const found = differences(trimmed(old), trimmed(now));
    return [
      linesOf(
        old,
        found.map((d) => d.old),
      ),
      linesOf(
        now,
        found.map((d) => d.now),
      ),
    ];
  });
  const isShort = $derived(
    !whole && compared.flat().some(({ near }) => near) && compared.flat().some(({ near }) => !near),
  );
</script>

<div class="@container mt-3.5">
  <div class="grid gap-3 @2xl:grid-cols-2">
    {#each sides as { title }, side (side)}
      {const lines = $derived(compared[side] ?? [])}
      <div class="flex min-w-0 flex-col">
        <p class="mb-1 text-small text-muted">{title}</p>
        <pre
          class="max-h-72 flex-1 overflow-auto rounded-lg bg-paper py-2 font-mono text-small leading-relaxed whitespace-pre-wrap shadow-[inset_0_0_0_1px_var(--line)] select-text"
        >{#each lines as { parts, near }, i (i)}{#if near || !isShort}<span
                class="block min-h-[1lh] px-3"
                >{#each parts as { text, changed }, n (n)}<span
                    class={[changed && "bg-accent/18"]}
                    >{text}</span
                  >{/each}</span
              >{:else if i === 0 || lines[i - 1]?.near}<span class="block px-3">…</span
              >{/if}{/each}</pre>
        {#if action}<div class="mt-2.5">{@render action(side)}</div>{/if}
      </div>
    {/each}
  </div>
  {#if isShort}
    <Button kind="ghost" class="mt-1.5 text-small" onclick={() => (whole = true)}>
      {t("Show all of it")}
    </Button>
  {/if}
</div>
