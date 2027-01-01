<!-- One of a few choices that change what is shown. -->
<script lang="ts" generics="T extends string">
  // Not an interface: the types for authors of extensions could not name one that depends on T.
  const {
    value,
    items,
    onchange,
  }: {
    value: T;
    items: readonly (readonly [T, string])[];
    onchange: (value: T) => void;
  } = $props();

  function onkeydown(event: KeyboardEvent & { currentTarget: HTMLElement }) {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    const next = items[items.findIndex(([id]) => id === value) + step];
    if (step === 0 || !next) return;
    event.preventDefault();
    onchange(next[0]);
    event.currentTarget.querySelectorAll("button")[items.indexOf(next)]?.focus();
  }
</script>

<div
  role="tablist"
  tabindex="-1"
  {onkeydown}
  class="no-drag inline-flex max-w-full flex-wrap gap-0.5 rounded-[9px] bg-sunken p-0.5"
>
  {#each items as [id, label] (id)}
    <button
      type="button"
      role="tab"
      aria-selected={id === value}
      tabindex={id === value ? 0 : -1}
      onclick={() => onchange(id)}
      class="min-h-[26px] rounded-[7px] px-3 py-1 text-muted transition-colors duration-120 hover:text-ink aria-selected:bg-raised aria-selected:font-medium aria-selected:text-ink aria-selected:shadow-raised"
    >
      {label}
    </button>
  {/each}
</div>
