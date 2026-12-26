<!-- Rows that belong together, inside one frame. -->
<script lang="ts">
  import type { Snippet } from "svelte";

  const { children }: { children: Snippet } = $props();
</script>

<div class="divide-y divide-line overflow-hidden rounded-xl bg-raised shadow-raised">
  {@render children()}
</div>
