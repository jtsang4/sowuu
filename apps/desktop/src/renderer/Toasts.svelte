<script lang="ts">
  import { t } from "@sowuu/ui";
  import { dismiss, holdToasts, toasts } from "./toasts.svelte.ts";

  function onkeydown(event: KeyboardEvent) {
    if (
      !(event.metaKey || event.ctrlKey) ||
      event.shiftKey ||
      event.altKey ||
      event.key.toLowerCase() !== "z"
    )
      return;
    const target = event.target as HTMLElement | null;
    if (
      target?.isContentEditable ||
      target?.tagName === "INPUT" ||
      target?.tagName === "TEXTAREA" ||
      target?.tagName === "SELECT"
    ) {
      return;
    }
    const last = toasts.list.findLast((item) => item.undo);
    if (!last?.undo) return;
    event.preventDefault();
    last.undo();
    dismiss(last.id);
  }
</script>

<svelte:window {onkeydown} />

<!-- A permanently open top-layer live region so screen readers always announce new messages and toasts sit above dialogs. -->
<div
  role="status"
  aria-live="polite"
  aria-atomic="false"
  popover="manual"
  {@attach (node) => {
    node.showPopover();
    const enter = () => holdToasts(true);
    const leave = () => holdToasts(false);
    node.addEventListener("focusin", enter);
    node.addEventListener("focusout", leave);
    node.addEventListener("pointerenter", enter);
    node.addEventListener("pointerleave", leave);
    return () => {
      node.removeEventListener("focusin", enter);
      node.removeEventListener("focusout", leave);
      node.removeEventListener("pointerenter", enter);
      node.removeEventListener("pointerleave", leave);
      holdToasts(false);
      if (node.matches(":popover-open")) node.hidePopover();
    };
  }}
  {@attach (node) => {
    if (toasts.list.length === 0) return;
    if (document.querySelector("dialog[open]")) {
      if (node.matches(":popover-open")) node.hidePopover();
      node.showPopover();
    }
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
          aria-label={t("Undo: {what}", { what: text })}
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
