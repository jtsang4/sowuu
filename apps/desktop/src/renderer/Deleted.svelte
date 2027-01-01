<!-- What the user deleted. No source brings it back, so they can do it here. -->
<script lang="ts">
  import { Search } from "@lucide/svelte";
  import { ago, Button, count, Glyph, Row, Rows, Section, t } from "@sowuu/ui";
  import { call, live, Task } from "./core.svelte.ts";
  import { kindNames } from "./kinds.svelte.ts";
  import { Selection } from "./selection.svelte.ts";
  import SelectionBar from "./SelectionBar.svelte";
  import { toast } from "./toasts.svelte.ts";

  const PAGE = 100;
  let query = $state("");
  const words = $derived(query.trim());
  let limit = $derived((void words, PAGE));
  const selection = $derived((void words, new Selection()));
  const deleted = live("deleted", () => ({ limit, ...(words && { query: words }) }));
  const nameOf = kindNames();
  const restore = new Task(async (uris: string[]) => {
    const { restored, waiting, lost } = await call("undelete", { uris, actor: "desktop" });
    const said = [
      restored === 1 && t("Restored"),
      restored > 1 && t("Restored {n} resources", { n: count(restored) }),
      waiting === 1 && t("It returns when a device that still has it is there."),
      waiting > 1 &&
        t("{n} return when a device that still has them is there.", { n: count(waiting) }),
      lost > 0 && t("The content of {n} is not on this device any more.", { n: count(lost) }),
    ];
    toast(said.filter(Boolean).join(" "));
  });
  const restoreChosen = new Task(() =>
    selection.handle(t("Restoring…"), deleted.data?.count ?? 0, restore.run),
  );
</script>

<main class="min-w-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
  <div class="drag under-scroll sticky top-0 z-2 h-13 bg-paper"></div>
  <div class="mx-auto max-w-[46rem] px-6 pt-1 pb-20 @2xl:px-10">
    {#if deleted.data}
      {const { items, waiting, count: total } = $derived(deleted.data)}
      <Section
        title={t("Deleted")}
        hint={t("It stays away on all your devices, even if its source still has it.")}
      >
        {#if items.length > 0 || words}
          <label
            class="mb-2 flex h-8 items-center gap-2 rounded-lg bg-sunken px-2.5 text-faint transition-shadow duration-120 focus-within:shadow-[inset_0_0_0_1.5px_var(--accent-fill)]"
          >
            <Search size={14} strokeWidth={1.6} class="shrink-0" />
            <input
              bind:value={query}
              placeholder={t("Search in {name}", { name: t("Deleted") })}
              aria-label={t("Search in {name}", { name: t("Deleted") })}
              class="w-full bg-transparent text-ink outline-none select-text placeholder:text-faint"
            />
          </label>
        {/if}
        {#if items.length > 0}
          <div class="mb-2 pl-4">
            <SelectionBar
              {total}
              {selection}
              addresses={() => call("deletedAddresses", { ...(words && { query: words }) })}
            >
              <Button disabled={restoreChosen.busy} onclick={restoreChosen.run}>
                {t("Restore")}
              </Button>
            </SelectionBar>
          </div>
          <Rows>
            {#each items as { uri, type, title, time, revision, collected } (uri)}
              {const isLost = $derived(revision === null && !collected)}
              <Row
                {title}
                detail={[
                  nameOf(type),
                  t("Deleted {time}", { time: ago(time) }),
                  ...(isLost ? [t("Its content is not on this device")] : []),
                ].join(" · ")}
              >
                {#snippet icon()}
                  <span class="flex items-center gap-3.5">
                    <input
                      type="checkbox"
                      aria-label={t("Select {name}", { name: title })}
                      class="accent-accent-fill"
                      checked={selection.has(uri)}
                      onclick={(event) => {
                        if (event.shiftKey)
                          selection.extend(
                            uri,
                            items.map((item) => item.uri),
                          );
                        else selection.toggle(uri);
                        event.currentTarget.checked = selection.has(uri);
                      }}
                    />
                    <Glyph kind={type} />
                  </span>
                {/snippet}
                <Button
                  kind="ghost"
                  disabled={restore.busy}
                  onclick={() => {
                    if (selection.has(uri)) selection.toggle(uri);
                    void restore.run([uri]);
                  }}
                >
                  {t("Restore")}
                </Button>
              </Row>
            {/each}
          </Rows>
          {#if items.length < total}
            <div class="p-3 text-center">
              <Button onclick={() => (limit += PAGE * 2)}>{t("Show more")}</Button>
            </div>
          {/if}
        {:else}
          <p class="text-muted">{t("Nothing here")}</p>
        {/if}
        {#if waiting > 0}
          <p class="mt-3.5 max-w-lg text-small text-muted">
            {waiting === 1
              ? t(
                  "1 more was deleted with others from its source or became part of another resource.",
                )
              : t(
                  "{n} more were deleted with others from their source or became part of other resources.",
                  { n: count(waiting) },
                )}
            {t("What the source still has returns when it is collected again.")}
          </p>
        {/if}
      </Section>
    {/if}
  </div>
</main>
