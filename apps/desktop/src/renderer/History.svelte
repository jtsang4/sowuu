<script lang="ts">
  import { Button, fullDate, t } from "@sowuu/ui";
  import { call, live, Task } from "./core.svelte.ts";

  const { uri, ondone }: { uri: string; ondone: () => void } = $props();
  const versions = live("history", () => ({ uri }));
  const devices = live("devices", () => ({}));
  let chosen = $state<string | null>(null);
  const selected = $derived(versions.data?.find((v) => v.id === chosen) ?? versions.data?.[0]);
  const text = live("readRevision", () =>
    selected && !selected.deleted ? { uri, revision: selected.id } : null,
  );
  const restore = new Task(async (revision: string) => {
    await call("restore", { uri, revision, actor: "desktop" });
    ondone();
  });
</script>

<div class="flex h-[60vh] gap-5">
  <ol class="w-56 shrink-0 overflow-y-auto">
    {#each versions.data ?? [] as version (version.id)}
      <li>
        <button
          type="button"
          onclick={() => (chosen = version.id)}
          class={[
            "block w-full rounded-lg px-2.5 py-1.5 text-left",
            version.id === selected?.id ? "bg-select" : "hover:bg-hover",
          ]}
        >
          <span class="block">{fullDate(version.time)}</span>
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
      class="min-h-0 flex-1 overflow-auto rounded-xl bg-sunken px-4 py-3 font-mono text-small leading-relaxed whitespace-pre-wrap shadow-[inset_0_0_0_1px_var(--line)] select-text"
      >{
        selected?.deleted ? "" : (text.data ?? t("This version's text is not on this device"))
      }</pre>
    <div class="mt-3 flex justify-end">
      <Button
        kind="primary"
        disabled={
          !selected ||
          selected === versions.data?.[0] ||
          selected.deleted ||
          !selected.available ||
          restore.busy
        }
        onclick={() => selected && restore.run(selected.id)}
      >
        {t("Restore this version")}
      </Button>
    </div>
  </div>
</div>
