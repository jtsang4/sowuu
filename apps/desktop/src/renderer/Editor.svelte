<script lang="ts">
  import { Button, ConfirmButton, t } from "@sowuu/ui";
  import { untrack } from "svelte";
  import { call, live, Task } from "./core.svelte.ts";
  import { draftOf, keepDraft } from "./drafts.ts";
  import type { FullResource } from "./resource.ts";
  import SideBySide from "./SideBySide.svelte";

  const { resource, onclose }: { resource: FullResource; onclose: () => void } = $props();
  const uri = untrack(() => resource.uri);
  const draft = draftOf(uri);
  /** The version the user started from. The core merges what others changed since then. */
  let base = $state(draft?.base ?? untrack(() => resource.revision));
  const original = live("readRevision", () => ({ uri, revision: base }));
  let text = $state<string | null>(draft?.text ?? null);
  /** The version with other text in the same lines, so that the user has to choose. */
  let rival = $state<string | null>(null);
  const theirs = live("readRevision", () => (rival ? { uri, revision: rival } : null));

  function write(value: string) {
    text = value;
    keepDraft(uri, { base, text });
  }
  function close() {
    keepDraft(uri, null);
    onclose();
  }
  /** Both texts become versions, so that this choice can be taken back too. */
  const giveWay = new Task(async (revision: string) => {
    const files = { "index.md": text ?? "" };
    await call("write", { uri, files, base: revision, actor: "desktop" });
    await call("restore", { uri, revision, actor: "desktop" });
    close();
  });
  const save = new Task(async (over: string) => {
    const saved = text ?? "";
    let revision: string;
    try {
      const files = { "index.md": saved };
      ({ revision } = await call("write", { uri, files, base: over, actor: "desktop" }));
    } catch (error) {
      // Asked again, because news of a change may still be on its way to this window.
      const now = await call("read", { uri });
      if (!now || now.revision === over) throw error;
      rival = now.revision;
      return;
    }
    if (text === saved) return close();
    // The user went on typing. What they see builds on the saved text, unless others added to that.
    rival = null;
    if ((await call("readRevision", { uri, revision })) === saved) base = revision;
    keepDraft(uri, { base, text: text ?? "" });
  });
</script>

{#if rival && theirs.data != null && text !== null}
  <section class="mb-5 rounded-xl bg-warn-soft p-4 shadow-[inset_0_0_0_1px_var(--warn-line)]">
    <h2 class="font-semibold text-warn">{t("Somebody else changed the same lines")}</h2>
    <p class="mt-0.5 text-muted">
      {t("Take what you need from the other text, or choose one. Both stay in Versions.")}
    </p>
    <SideBySide
      sides={[
        { title: t("Changed meanwhile"), text: theirs.data },
        { title: t("Your text"), text },
      ]}
    >
      {#snippet action(side)}
        {#if side === 0}
          <Button disabled={giveWay.busy} onclick={() => rival && giveWay.run(rival)}>
            {t("Keep theirs")}
          </Button>
        {:else}
          <Button disabled={save.busy} onclick={() => rival && save.run(rival)}>
            {t("Save mine")}
          </Button>
        {/if}
      {/snippet}
    </SideBySide>
  </section>
{/if}
<textarea
  {@attach (node) => {
    // The menu this was chosen in returns the focus to its button first.
    const timer = setTimeout(() => node.focus());
    return () => clearTimeout(timer);
  }}
  aria-label={t("Text")}
  value={text ?? original.data ?? ""}
  oninput={(event) => write(event.currentTarget.value)}
  onkeydown={(event) => {
    const mod = event.metaKey || event.ctrlKey;
    if (mod && (event.key === "s" || event.key === "Enter") && text !== null) void save.run(base);
    if (event.key === "Escape" && text === null) onclose();
  }}
  class="field min-h-[55vh] resize-none px-4 py-3 font-mono text-base leading-relaxed [field-sizing:content]"
></textarea>
<div class="mt-3 flex justify-end gap-2">
  {#if text === null}
    <Button onclick={onclose}>{t("Cancel")}</Button>
  {:else}
    <ConfirmButton
      label={t("Cancel")}
      question={t("Discard what you wrote?")}
      consequence={t("If you only leave this page, your text stays here until you come back.")}
      confirm={t("Discard")}
      onconfirm={close}
    />
  {/if}
  <Button
    kind="primary"
    disabled={text === null || save.busy || rival !== null}
    onclick={() => save.run(base)}
  >
    {t("Save")}
  </Button>
</div>
