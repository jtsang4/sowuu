<script lang="ts">
  import type { Snippet } from "svelte";

  const { label, hint, children }: { label: string; hint?: string; children: Snippet } = $props();
</script>

<label class="block">
  <span class="mb-1.5 block font-medium">{label}</span>
  {@render children()}
  {#if hint}<span class="mt-1.5 block text-small text-muted">{hint}</span>{/if}
</label>
