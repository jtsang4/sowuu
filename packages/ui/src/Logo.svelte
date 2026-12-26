<script lang="ts">
  import { LOGO } from "./logo.ts";

  interface Props {
    size?: number;
    /** `turn`: moves into place once. `busy`: the arms turn while something is going on. */
    motion?: "turn" | "busy";
  }
  const { size = 20, motion }: Props = $props();
</script>

<svg viewBox="14 14 72 72" width={size} height={size} fill="none" aria-hidden="true" class={motion}>
  <g stroke="currentColor" stroke-width={LOGO.stroke}>
    <path d={LOGO.top} />
    <path d={LOGO.bottom} />
  </g>
  <circle cx="50" cy="50" r={LOGO.core} />
</svg>

<style>
  svg {
    /* The arms reach over the edge while they turn. */
    overflow: visible;
  }
  g,
  circle {
    transform-box: view-box;
    transform-origin: 50% 50%;
  }
  circle {
    fill: var(--accent-fill);
  }
  .turn g {
    animation: turn 1100ms cubic-bezier(0.16, 1, 0.3, 1) backwards;
  }
  .turn circle {
    animation: grow 700ms cubic-bezier(0.16, 1, 0.3, 1) backwards;
  }
  .busy g {
    animation: spin 1.4s linear infinite;
  }
  @keyframes turn {
    from {
      opacity: 0;
      transform: rotate(-120deg);
    }
  }
  @keyframes grow {
    from {
      opacity: 0;
      transform: scale(0.3);
    }
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
</style>
