<script lang="ts">
  import { ago, Button, exactTime, t } from "@sowuu/ui";
  import { call, live, Task } from "./core.svelte.ts";

  const { uri, ondone }: { uri: string; ondone: () => void } = $props();
  const versions = live("history", () => ({ uri }));
  const devices = live("devices", () => ({}));
  const list = $derived(versions.data ?? []);
  let chosen = $state<string | null>(null);
  const at = $derived(
    Math.max(
      0,
      list.findIndex((v) => v.id === chosen),
    ),
  );
  const selected = $derived(list[at]);
  /** The version before the selected one, to mark what changed. */
  const older = $derived(list.slice(at + 1).find((v) => v.available && !v.deleted));

  const text = live("readRevision", () =>
    selected && !selected.deleted ? { uri, revision: selected.id } : null,
  );
  const before = live("readRevision", () => (older ? { uri, revision: older.id } : null));
  const lines = $derived.by(() => {
    if (!selected || selected.deleted || text.data == null) return [];
    const known = older && before.data ? new Set(before.data.split("\n")) : null;
    return text.data.split("\n").map((line) => ({ line, added: known?.has(line) === false }));
  });
  const restore = new Task(async (revision: string) => {
    await call("restore", { uri, revision, actor: "desktop" });
    ondone();
  });
</script>

<div class="flex h-[60vh] gap-5">
  <ol class="w-56 shrink-0 overflow-y-auto">
    {#each list as version, i (version.id)}
      <li>
        <button
          type="button"
          title={ago(version.time)}
          onclick={() => (chosen = version.id)}
          class={[
            "block w-full rounded-lg px-2.5 py-1.5 text-left",
            i === at ? "bg-select" : "hover:bg-hover",
          ]}
        >
          <span class="flex justify-between gap-2">
            <span class="tabular-nums">{exactTime(version.time)}</span>
            {#if i === 0}<span class="text-small text-faint">{t("Current")}</span>{/if}
          </span>
          <span class="data block truncate text-muted">
            {[
              version.deleted ? t("Deleted") : version.actor,
              devices.data?.find((d) => d.id === version.device)?.name,
            ]
              .filter(Boolean)
              .join(" @ ")}
          </span>
        </button>
      </li>
    {/each}
  </ol>
  <div class="flex min-w-0 flex-1 flex-col">
    <pre
      class="min-h-0 flex-1 overflow-auto rounded-xl bg-sunken py-3 font-mono text-small leading-relaxed whitespace-pre-wrap shadow-[inset_0_0_0_1px_var(--line)] select-text"
    >{#each lines as { line, added }, i (i)}<span
          class={["block min-h-[1lh] px-4", added && "bg-accent-fill/14"]}>{line}</span
        >{:else}<span class="px-4 text-muted"
          >{selected && !selected.deleted && text.data === null
            ? t("This version's text is not on this device")
            : ""}</span
        >{/each}</pre>
    <div class="mt-3 flex items-center justify-between">
      <span class="text-small text-faint">
        {#if older && lines.some((x) => x.added)}{t("Marked lines are new in this version")}{/if}
      </span>
      <Button
        kind="primary"
        disabled={at === 0 || !selected?.available || selected.deleted || restore.busy}
        onclick={() => selected && restore.run(selected.id)}
      >
        {t("Restore this version")}
      </Button>
    </div>
  </div>
</div>
