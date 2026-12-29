<!--
  Icons for kinds of content. Each one holds a core, like the logo: a filled dot in the colour of
  its kind, inside 1.4 px lines on a 16 px grid.
-->
<script lang="ts" module>
  const HOME = {
    lines: "M12.75 3.25H8A4.75 4.75 0 0 0 3.25 8v.5M3.25 12.75H8A4.75 4.75 0 0 0 12.75 8v-.5",
    core: [8, 8, 1.9],
  };
  const SHAPES: Record<string, { lines: string; core: number[] }> = {
    home: HOME,
    everything: {
      lines:
        "M2.75 5.25 8 2.5l5.25 2.75L8 8zM2.75 8.25l3 1.55M13.25 8.25l-3 1.55M2.75 11 8 13.75 13.25 11",
      core: [8, 10.4, 1.4],
    },
    deleted: {
      lines:
        "M2.75 4.75h10.5M6 4.5V3.25A.75.75 0 0 1 6.75 2.5h2.5a.75.75 0 0 1 .75.75V4.5M4 4.75l.55 7.35a1.5 1.5 0 0 0 1.5 1.4h3.9a1.5 1.5 0 0 0 1.5-1.4L12 4.75",
      core: [8, 9.1, 1.6],
    },
    "agent-session": {
      lines:
        "M5 2.75h6a2.75 2.75 0 0 1 2.75 2.75v3A2.75 2.75 0 0 1 11 11.25H8.25L5 13.75v-2.5A2.75 2.75 0 0 1 2.25 8.5v-3A2.75 2.75 0 0 1 5 2.75Z",
      core: [8, 7, 1.9],
    },
    todo: { lines: "M13.5 8a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0Z", core: [8, 8, 1.9] },
    project: {
      lines:
        "M6 2.75H4.5A1.75 1.75 0 0 0 2.75 4.5V6M10 2.75h1.5a1.75 1.75 0 0 1 1.75 1.75V6M6 13.25H4.5a1.75 1.75 0 0 1-1.75-1.75V10M10 13.25h1.5a1.75 1.75 0 0 0 1.75-1.75V10",
      core: [8, 8, 2.3],
    },
    note: {
      lines:
        "M9.5 2.75h-5A1.75 1.75 0 0 0 2.75 4.5v7a1.75 1.75 0 0 0 1.75 1.75h7a1.75 1.75 0 0 0 1.75-1.75v-5zM5.5 10.5h5",
      core: [6.6, 7, 1.6],
    },
  };
  const OTHER = { lines: "M8 2.25 13 5.1v5.8L8 13.75 3 10.9V5.1z", core: [8, 8, 1.9] };
</script>

<script lang="ts">
  import { kindColor } from "./kinds.ts";

  const { kind, size = 16 }: { kind: string; size?: number } = $props();
  const name = $derived(kind.split("/")[0] ?? "");
  const shape = $derived(SHAPES[name] ?? OTHER);
  const color = $derived(
    /^(home|everything)$/.test(name)
      ? "var(--accent-fill)"
      : name === "deleted"
        ? "var(--faint)"
        : kindColor(name),
  );
</script>

<svg viewBox="0 0 16 16" width={size} height={size} fill="none" aria-hidden="true" class="shrink-0">
  <path
    d={shape.lines}
    stroke="currentColor"
    stroke-width="1.4"
    stroke-linecap="round"
    stroke-linejoin="round"
  />
  <circle cx={shape.core[0]} cy={shape.core[1]} r={shape.core[2]} fill={color} />
</svg>
