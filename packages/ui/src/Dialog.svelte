<script lang="ts">
  import type { Snippet } from "svelte";
  import { t } from "./i18n.svelte.ts";
  import IconButton from "./IconButton.svelte";
  import { provideSubject } from "./subject.ts";

  interface Props {
    title: string;
    onclose: () => void;
    children: Snippet;
    wide?: boolean;
    /** Only a button inside closes it, for what is shown once. */
    required?: boolean;
  }
  /** Show it with `{#if}`. It opens when it appears and calls `onclose` when the user leaves it. */
  const { title, onclose, children, wide = false, required = false }: Props = $props();
  /** A click that misses the dialog must not throw away what was typed. */
  let typed = $state(false);
  provideSubject(undefined);
</script>

<dialog
  aria-label={title}
  {@attach (node) => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    node.showModal();
    return () => {
      if (
        opener?.isConnected &&
        (!document.activeElement ||
          document.activeElement === document.body ||
          node.contains(document.activeElement))
      ) {
        opener.focus();
      }
    };
  }}
  {onclose}
  oninput={() => (typed = true)}
  closedby={required ? "none" : typed ? "closerequest" : "any"}
  class={[
    "overlay m-auto max-h-[85vh] flex-col overflow-hidden rounded-[14px] bg-raised text-ink shadow-float outline-none open:flex",
    wide ? "w-[min(60rem,92vw)]" : "w-[min(28rem,92vw)]",
  ]}
>
  <header class="flex items-center justify-between gap-4 px-5 pt-4 pb-1">
    <h2 class="wide text-lead font-semibold">{title}</h2>
    {#if !required}
      <IconButton
        label={t("Close")}
        class="-mr-2"
        onclick={(event) => event.currentTarget.closest("dialog")?.close()}
      >
        <svg
          viewBox="0 0 16 16"
          width="16"
          stroke="currentColor"
          stroke-width="1.5"
          aria-hidden="true"
        >
          <path d="m4 4 8 8m0-8-8 8" />
        </svg>
      </IconButton>
    {/if}
  </header>
  <div class="min-h-0 overflow-y-auto px-5 pt-2 pb-5">{@render children()}</div>
</dialog>
