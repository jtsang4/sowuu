<script lang="ts">
  import { t } from "@sowuu/ui";
  import { dismiss, toasts } from "./toasts.svelte.ts";
</script>

<!-- A popover, so that messages also show above an open dialog. -->
<div
  role="status"
  popover="manual"
  {@attach (node) => {
    if (toasts.list.length === 0) return;
    node.showPopover();
    return () => node.hidePopover();
  }}
  class="pointer-events-none inset-x-0 top-auto bottom-6 m-0 w-full flex-col items-center gap-2 overflow-visible bg-transparent open:flex"
>
  {#each toasts.list as { id, text, kind, undo } (id)}
    <div
      class={[
        "enter pointer-events-auto max-w-xl rounded-[10px] bg-raised px-3.5 py-2 whitespace-pre-line shadow-float select-text",
        kind === "error" ? "text-danger" : "text-ink",
      ]}
    >
      {text}
      {#if undo}
        <button
          type="button"
          class="ml-3 font-medium text-accent hover:underline"
          onclick={() => {
            undo();
            dismiss(id);
          }}
        >
          {t("Undo")}
        </button>
      {/if}
    </div>
  {/each}
</div>
