<!-- The versions of a resource or of one file in it, what each one changed, and the way back to one. -->
<script lang="ts">
  import { ArrowLeft } from "@lucide/svelte";
  import { ago, Button, count, exactTime, fileSize, t } from "@sowuu/ui";
  import { untrack } from "svelte";
  import { actorName } from "./changes.svelte.ts";
  import { call, live, Task } from "./core.svelte.ts";
  import Lines from "./Lines.svelte";
  import { changedLines, wholeText } from "./lines.ts";
  import { INDEX } from "@sowuu/core/names";
  import { type FullResource, kindOfFile, type Versions } from "./resource.ts";
  import { toast } from "./toasts.svelte.ts";

  interface Props {
    resource: FullResource;
    file?: string;
    ondone: () => void;
  }
  const { resource, file, ondone }: Props = $props();
  const uri = $derived(resource.uri);
  let base = $state(untrack(() => resource.revision));
  /** The one file that is looked at. In the versions of a whole resource, a click on a name chooses it. */
  let only = $state(untrack(() => file));
  const PAGE = 50;
  let limit = $state(PAGE);
  let chosen = $state<string | null>(null);
  const versions = live("history", () => ({ uri, file: only }));
  const list = $derived<Versions>(versions.data ?? []);
  const hasFiles = $derived(
    resource.files.length > 1 ||
      list.some((v) => v.count > 1 || v.changes.some((c) => c.file !== INDEX)),
  );
  /** At first the newest version that says something. One that only joins two others changed no file. */
  const at = $derived.by(() => {
    if (chosen === null) {
      return Math.max(
        0,
        list.findIndex((v) => !hasFiles || v.changed > 0 || v.deleted),
      );
    }
    return Math.max(
      0,
      list.findIndex((v) => v.id === chosen),
    );
  });
  const shownVersions = $derived(Math.max(limit, at + 1));
  const selected = $derived(list[at]);
  let shownFiles = $derived((void selected?.id, 100));
  /** Whether the right side shows one text, or a list of files with what changed in each. */
  const name = $derived(only ?? (hasFiles ? undefined : INDEX));

  const comparison = live("compare", () =>
    selected && !selected.deleted ? { uri, file: only, to: selected.id } : null,
  );
  const text = live("readFile", () =>
    selected && !selected.deleted && name !== undefined
      ? { uri, file: name, revision: selected.id }
      : null,
  );
  /** Nothing that still belongs to the version chosen before. */
  const compared = $derived(comparison.data?.to?.id === selected?.id ? comparison.data : undefined);
  const shown = $derived(text.data?.revision === selected?.id ? text.data : undefined);

  const LONG = 4000;
  const lines = $derived.by(() => {
    if (!compared || selected?.deleted) return [];
    const { files } = compared;
    const change =
      files.find((f) => f.file === (selected?.file?.name ?? name)) ??
      (only !== undefined && files.length === 1 ? files[0] : undefined);
    // Where everything is new, marks would only tint the whole text.
    const hunks = change?.change === "added" ? [] : (change?.hunks ?? []);
    if (!shown || !("text" in shown)) return changedLines(hunks);
    const whole = wholeText(shown.text, hunks);
    return whole.length > LONG && hunks.length > 0 ? changedLines(hunks) : whole;
  });
  const isMarked = (mark: string) => lines.some((line) => line.mark === mark);

  function look(at?: string) {
    chosen = selected?.id ?? null;
    only = at;
    limit = PAGE;
  }

  const restore = new Task(
    async (revision: string) => {
      if (only === undefined) {
        await call("restore", { uri, revision, base, actor: "desktop" });
      } else {
        const done = await call("restoreFile", {
          uri,
          file: only,
          revision,
          base,
          actor: "desktop",
        });
        const values = { file: done.file, time: exactTime(done.time) };
        toast(
          done.changed
            ? t("{file} is as it was at {time}. No other file changed.", values)
            : t("{file} is like this already", values),
        );
      }
      ondone();
    },
    { inForm: true },
  );
  const canRestore = $derived.by(() => {
    if (!selected || at === 0 || selected.deleted) return false;
    return only === undefined
      ? selected.file === undefined && compared?.to?.available === true
      : selected.file?.size != null && shown?.size != null;
  });
  const canTakeBack = $derived(
    only === undefined &&
      resource.kind === "authored" &&
      selected !== undefined &&
      !selected.merged &&
      at < list.length - 1,
  );
  const takeBack = new Task(
    async (revision: string) => {
      const res = await call("undo", { uri, version: revision, actor: "desktop" });
      const [item] = res.items;
      if (!item) toast(t("Nothing to take back"));
      else {
        const back = item.revision;
        const msg =
          item.outcome === "merged"
            ? t("Took back this change and kept later edits")
            : item.outcome === "conflict"
              ? t("Kept later edits and added the earlier version as a conflict copy")
              : item.outcome === "kept"
                ? t("Kept later edits")
                : t("Took back this change");
        toast(
          msg,
          back ? { undo: () => void call("undo", { uri, version: back, actor: "desktop" }) } : {},
        );
      }
      ondone();
    },
    { inForm: true },
  );

  const CHANGES = {
    added: () => t("Added"),
    back: () => t("Brought back"),
    changed: () => "",
    deleted: () => t("Deleted"),
    moved: (other = "") => t("Moved from {file}", { file: other }),
  };
  /** What a version did, where its time does not say enough. */
  function summaryOf({ deleted, file: one, changes, changed, merged }: Versions[number]): string {
    if (one) {
      const isGone = one.change === "moved" && one.size === null;
      return isGone
        ? t("Moved to {file}", { file: one.other ?? "" })
        : CHANGES[one.change](one.other);
    }
    if (deleted || !hasFiles) return "";
    if (!changes[0]) return merged ? t("Merged from two devices") : "";
    if (changed === 1) return changes[0].file;
    return t("{file} and {n} more", { file: changes[0].file, n: count(changed - 1) });
  }
  const WHY = {
    binary: () => t("This is no text, so its changes cannot be shown"),
    missing: () => t("This version's text is not on this device"),
    large: () => t("This is too much text to compare"),
  };
  const intoView = (node: HTMLElement) => {
    void lines;
    node.querySelector("ins, del")?.scrollIntoView({ block: "center" });
  };
  const frame =
    "overflow-auto rounded-xl bg-sunken py-3 font-mono text-small leading-relaxed whitespace-pre-wrap shadow-[inset_0_0_0_1px_var(--line)] select-text";
</script>

{#if only !== undefined}
  <p class="mb-2 flex h-7 items-center gap-1">
    {#if file === undefined}
      <Button kind="ghost" class="-ml-2.5" onclick={() => look()}>
        <ArrowLeft size={14} strokeWidth={1.6} />{t("All files")}
      </Button>
    {/if}
    <span class="truncate font-mono text-small text-muted">{only}</span>
  </p>
{/if}
<div class="flex h-[65vh] flex-col gap-4 sm:flex-row sm:gap-5">
  <div class="max-h-36 shrink-0 overflow-y-auto sm:max-h-none sm:w-56">
    <ol>
      {#each list.slice(0, shownVersions) as version, i (version.id)}
        {const summary = $derived(summaryOf(version))}
        <li>
          <button
            type="button"
            title={ago(version.time)}
            aria-current={i === at}
            onclick={() => {
              chosen = version.id;
              if (i === 0) {
                base = version.id;
                restore.error = null;
              }
            }}
            class={[
              "block w-full rounded-lg px-2.5 py-1.5 text-left",
              i === at ? "bg-select" : "hover:bg-hover",
            ]}
          >
            <span class="flex justify-between gap-2">
              <span class="tabular-nums">{exactTime(version.time)}</span>
              {#if i === 0}
                <span class={["text-small", i === at ? "text-muted" : "text-faint"]}>
                  {t("Current")}
                </span>
              {/if}
            </span>
            <span class="data block truncate text-muted">
              {[version.deleted ? t("Deleted") : actorName(version.actor), version.deviceName]
                .filter(Boolean)
                .join(" @ ")}
            </span>
            {#if summary}
              <span class="block truncate text-small" title={summary}>{summary}</span>
            {/if}
          </button>
        </li>
      {/each}
    </ol>
    {#if shownVersions < list.length}
      <Button kind="ghost" class="mt-1" onclick={() => (limit = shownVersions + PAGE * 4)}>
        {t("Show older ones")}
      </Button>
    {/if}
  </div>
  <div class="flex min-w-0 flex-1 flex-col">
    {#if name !== undefined}
      {#if lines.length > 0}
        <pre {@attach intoView} class={["min-h-0 flex-1", frame]}><Lines {lines} /></pre>
      {:else}
        <p class={["min-h-0 flex-1 px-4 text-muted", frame]}>
          {#if shown && "why" in shown && shown.why}{WHY[shown.why]()}{/if}
        </p>
      {/if}
    {:else}
      {const files = $derived(compared?.files ?? [])}
      <div class="min-h-0 flex-1 space-y-5 overflow-y-auto">
        {#each files.slice(0, shownFiles) as change (change.file)}
          {const [before, after] = $derived(change.sizes)}
          <section>
            <h3 class="mb-1.5 flex items-baseline gap-2.5">
              <button
                type="button"
                title={t("Versions of this file")}
                onclick={() => look(change.file)}
                class="min-w-0 truncate rounded font-mono text-small text-accent hover:underline"
              >
                {change.file}
              </button>
              <span class="shrink-0 text-small text-faint">
                {CHANGES[change.change](change.from)}
              </span>
            </h3>
            {#if change.hunks?.length}
              <pre class={["max-h-80", frame]}><Lines lines={changedLines(change.hunks)} /></pre>
            {:else if change.why}
              <p class="text-small text-muted">
                {kindOfFile(change.file)},
                {[before, after]
                  .filter((size) => size !== null)
                  .map(fileSize)
                  .join(" → ")}. {WHY[change.why]()}
              </p>
            {/if}
          </section>
        {:else}
          {#if compared && !selected?.deleted}
            <p class="text-muted">
              {selected?.merged
                ? t(
                    "This version joins what two devices changed. Their changes are in the versions before it.",
                  )
                : t("No file changed in this version")}
            </p>
          {/if}
        {/each}
        {#if files.length > shownFiles}
          <Button kind="ghost" onclick={() => (shownFiles += 200)}>
            {t("And {n} more files", { n: count(files.length - shownFiles) })}
          </Button>
        {/if}
      </div>
    {/if}
    <div class="mt-3 flex min-h-7 flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <span class="min-w-0 text-small text-faint">
        {#if restore.error ?? takeBack.error}
          <span class="text-danger" role="alert">{restore.error ?? takeBack.error}</span>
        {:else if name === undefined}
          {t("Choose a file to see its versions and bring back only this one")}{#if canRestore}
            &nbsp;· {t("Restoring replaces later edits.")}
          {/if}
        {:else}
          {const hint = $derived(
            isMarked("removed")
              ? t("Marked lines are new in this version, crossed out ones were removed")
              : isMarked("new") && at < list.length - 1
                ? t("Marked lines are new in this version")
                : "",
          )}
          {#if hint}{hint}{/if}{#if canRestore && only === undefined}
            {#if hint}{" · "}{/if}{t("Restoring replaces later edits.")}
          {/if}
        {/if}
      </span>
      <span class="ml-auto flex flex-wrap items-center justify-end gap-2">
        {#if canTakeBack}
          <Button
            kind="primary"
            disabled={takeBack.busy || restore.busy}
            onclick={() => selected && takeBack.run(selected.id)}
          >
            {t("Take back this change")}
          </Button>
        {/if}
        {#if only === undefined || resource.kind === "authored"}
          <Button
            kind={canTakeBack || name === undefined ? "plain" : "primary"}
            disabled={!canRestore || restore.busy || takeBack.busy}
            onclick={() => selected && restore.run(selected.id)}
          >
            {#if only !== undefined}
              {t("Restore only this file")}
            {:else if name === undefined && selected}
              {t("Restore all {n} files", { n: count(selected.count) })}
            {:else}
              {t("Restore this version")}
            {/if}
          </Button>
        {/if}
      </span>
    </div>
  </div>
</div>
