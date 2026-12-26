<script lang="ts">
  import type { Snippet } from "svelte";
  import { t } from "./i18n.svelte.ts";
  import IconButton from "./IconButton.svelte";

  interface Props {
    title: string;
    onclose: () => void;
    children: Snippet;
    wide?: boolean;
  }
  /** Show it with `{#if}`. It opens when it appears and calls `onclose` when the user leaves it. */
  const { title, onclose, children, wide = false }: Props = $props();
</script>

<dialog
  aria-label={title}
  {@attach (node) => node.showModal()}
  {onclose}
  onclick={(event) => {
    if (event.target === event.currentTarget) event.currentTarget.close();
  }}
  class={[
    "overlay m-auto max-h-[85vh] flex-col overflow-hidden rounded-[14px] bg-raised text-ink shadow-float outline-none open:flex",
    wide ? "w-[min(60rem,92vw)]" : "w-[min(28rem,92vw)]",
  ]}
>
  <header class="flex items-center justify-between gap-4 px-5 pt-4 pb-1">
    <h2 class="wide text-lead font-semibold">{title}</h2>
    <IconButton
      label={t("Close")}
      class="-mr-2"
      onclick={(event) => event.currentTarget.closest("dialog")?.close()}
    >
      <svg viewBox="0 0 16 16" width="16" stroke="currentColor" stroke-width="1.5">
        <path d="m4 4 8 8m0-8-8 8" />
      </svg>
    </IconButton>
  </header>
  <div class="min-h-0 overflow-y-auto px-5 pt-2 pb-5">{@render children()}</div>
</dialog>
