<!-- How far something is, readable without colour: dashed, half, full. -->
<script lang="ts">
  import { STATUS_COLOR } from "./kinds.ts";

  const { status, size = 16 }: { status: string; size?: number } = $props();
  const color = $derived(STATUS_COLOR[status] ?? "var(--faint)");
</script>

<svg viewBox="0 0 16 16" width={size} height={size} fill="none" aria-hidden="true" class="shrink-0">
  <circle
    cx="8"
    cy="8"
    r="5.75"
    stroke={color}
    stroke-width="1.5"
    fill={status === "done" ? color : "none"}
    stroke-dasharray={status === "open" ? "2.4 1.9" : undefined}
  />
  {#if status === "doing" || status === "active"}
    <path d="M8 4.75a3.25 3.25 0 0 1 0 6.5z" fill={color} />
  {:else if status === "done"}
    <path d="m5.6 8.2 1.7 1.6 3.1-3.5" stroke="var(--paper)" stroke-width="1.6" />
  {:else if status !== "open"}
    <path d="M5.75 8h4.5" stroke={color} stroke-width="1.5" />
  {/if}
</svg>
