<script lang="ts">
  import { Button, t } from "@sowuu/ui";
  import { untrack } from "svelte";
  import { call, live, Task } from "./core.svelte.ts";
  import type { FullResource } from "./resource.ts";

  const { resource, onclose }: { resource: FullResource; onclose: () => void } = $props();
  // The version the user started from. A change from elsewhere must not be overwritten silently.
  const base = untrack(() => resource.revision);
  const original = live("readRevision", () => ({ uri: resource.uri, revision: base }));
  let text = $state<string | null>(null);
  const save = new Task(async () => {
    if (resource.revision !== base) {
      throw new Error(t("It changed meanwhile. Copy your text and edit again."));
    }
    await call("write", {
      uri: resource.uri,
      files: { "index.md": text ?? "" },
      actor: "desktop",
    });
    onclose();
  });
</script>

<!-- svelte-ignore a11y_autofocus -->
<textarea
  autofocus
  aria-label={t("Text")}
  value={text ?? original.data ?? ""}
  oninput={(event) => (text = event.currentTarget.value)}
  onkeydown={(event) => {
    const mod = event.metaKey || event.ctrlKey;
    if (mod && (event.key === "s" || event.key === "Enter") && text !== null) void save.run();
    if (event.key === "Escape" && text === null) onclose();
  }}
  class="field min-h-[55vh] resize-none px-4 py-3 font-mono text-base leading-relaxed [field-sizing:content]"
></textarea>
<div class="mt-3 flex justify-end gap-2">
  <Button onclick={onclose}>{t("Cancel")}</Button>
  <Button kind="primary" disabled={text === null || save.busy} onclick={save.run}>
    {t("Save")}
  </Button>
</div>
