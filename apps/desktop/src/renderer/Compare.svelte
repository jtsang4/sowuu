<!-- Two versions of one file, side by side, around the lines that differ. -->
<script lang="ts">
  import { t } from "@sowuu/ui";
  import { live } from "./core.svelte.ts";
  import { isImage } from "./resource.ts";

  interface Props {
    uri: string;
    revision: string;
    conflict: string;
    file: string;
  }
  const { uri, revision, conflict, file }: Props = $props();
  const current = live("readRevision", () => ({ uri, revision, file }));
  const other = live("readConflict", () => ({ uri, conflict, file }));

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
  const sides = $derived.by(() => {
    const [a, b] = [current.data, other.data];
    if (a == null || b == null || isImage(file) || a.includes("\0")) return null;
    return [
      { title: t("Current"), lines: around(a, b) },
      { title: t("Other version"), lines: around(b, a) },
    ];
  });
</script>

{#if sides}
  <div class="mt-3.5 grid grid-cols-2 gap-3">
    {#each sides as { title, lines } (title)}
      <div class="min-w-0">
        <p class="mb-1 text-small text-muted">{title}</p>
        <pre
          class="max-h-72 overflow-auto rounded-lg bg-paper py-2 font-mono text-small leading-relaxed whitespace-pre-wrap shadow-[inset_0_0_0_1px_var(--line)] select-text"
        >{#each lines as line, i (i)}<span
              class={["block min-h-[1lh] px-3", line.changed && "bg-accent-fill/14"]}
              >{line.text}</span
            >{/each}</pre>
      </div>
    {/each}
  </div>
{:else}
  <p class="mt-3 font-mono text-small">{file}</p>
{/if}
