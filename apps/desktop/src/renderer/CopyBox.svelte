<script lang="ts">
  import { Copy } from "@lucide/svelte";
  import { IconButton, t } from "@sowuu/ui";
  import { toast } from "./toasts.svelte.ts";

  const { text }: { text: string } = $props();
</script>

<div
  class="flex items-start gap-1 rounded-[9px] bg-sunken py-1.5 pr-1.5 pl-3 shadow-[inset_0_0_0_1px_var(--line)]"
>
  <code
    class="max-h-32 min-w-0 flex-1 overflow-y-auto py-1 font-mono text-small break-all whitespace-pre-wrap select-text"
  >
    {text}
  </code>
  <IconButton
    label={t("Copy")}
    onclick={() => {
      void window.sowuu.copy(text);
      toast(t("Copied"));
    }}
  >
    <Copy size={13} strokeWidth={1.6} />
  </IconButton>
</div>
