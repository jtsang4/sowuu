<!-- Why something failed, beside the form it belongs to. -->
<script lang="ts">
  import { t } from "./i18n.svelte.ts";

  const { text }: { text?: string | null } = $props();
</script>

{#if text}
  <p role="alert" class="rounded-lg text-danger select-text">{t(text)}</p>
{/if}
