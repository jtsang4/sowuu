<script lang="ts" module>
  export interface MenuItem {
    label: string;
    run: () => void;
    danger?: boolean;
  }
</script>

<script lang="ts">
  import type { Snippet } from "svelte";
  import IconButton from "./IconButton.svelte";

  const { label, items, children }: { label: string; items: MenuItem[]; children: Snippet } =
    $props();
  const id = $props.id();
  let trigger = $state<HTMLElement>();

  /** Arrow keys move the focus, as in the menus of the system. */
  function onkeydown(event: KeyboardEvent & { currentTarget: HTMLElement }) {
    const buttons = [...event.currentTarget.querySelectorAll("button")];
    if (buttons.length === 0) return;
    if (event.key === "Home") {
      event.preventDefault();
      buttons[0]?.focus();
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      buttons.at(-1)?.focus();
      return;
    }
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    buttons.at((at + step + buttons.length) % buttons.length)?.focus();
  }
</script>

<span bind:this={trigger} class="contents">
  <IconButton {label} popovertarget={id} style="anchor-name: --{id}">
    {@render children()}
  </IconButton>
</span>
<div
  {id}
  popover
  role="menu"
  tabindex="-1"
  {onkeydown}
  style="position-anchor: --{id}"
  class="menu overlay m-0 min-w-44 rounded-[10px] bg-raised p-1 text-ink shadow-float outline-none"
>
  {#each items as item, i (item.label)}
    <!-- svelte-ignore a11y_autofocus -->
    <button
      type="button"
      autofocus={i === 0}
      role="menuitem"
      popovertarget={id}
      popovertargetaction="hide"
      onclick={() => {
        trigger?.querySelector<HTMLElement>("button")?.focus();
        item.run();
      }}
      class={[
        "flex h-7 w-full items-center rounded-md px-2 text-left outline-none hover:bg-hover focus-visible:bg-hover focus-visible:outline-2 focus-visible:outline-accent-fill focus-visible:-outline-offset-2",
        item.danger && "text-danger",
      ]}
    >
      {item.label}
    </button>
  {/each}
</div>

<style>
  .menu {
    inset: auto;
    top: calc(anchor(bottom) + 5px);
    right: anchor(right);
    transform-origin: top right;
    position-try-fallbacks: flip-block;
  }
</style>
