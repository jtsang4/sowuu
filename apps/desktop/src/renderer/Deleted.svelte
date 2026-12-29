<!-- What the user deleted. No source brings it back, so they can do it here. -->
<script lang="ts">
  import { ago, Button, count, Glyph, Row, Rows, Section, t } from "@sowuu/ui";
  import { call, live, Task } from "./core.svelte.ts";
  import { kindNames } from "./kinds.svelte.ts";
  import { toast } from "./toasts.svelte.ts";

  const PAGE = 100;
  let limit = $state(PAGE);
  const deleted = live("deleted", () => ({ limit }));
  const nameOf = kindNames();
  const restore = new Task(async (uri: string) => {
    const { restored } = await call("undelete", { uris: [uri], actor: "desktop" });
    toast(
      restored > 0 ? t("Restored") : t("It returns when its source is checked and still has it."),
    );
  });
</script>

<main class="min-w-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
  <div class="drag under-scroll sticky top-0 z-2 h-13 bg-paper"></div>
  <div class="mx-auto max-w-[46rem] px-6 pt-1 pb-20 @2xl:px-10">
    {#if deleted.data}
      {const { items, waiting } = $derived(deleted.data)}
      <Section
        title={t("Deleted")}
        hint={t("It stays away on all your devices, even if its source still has it.")}
      >
        {#if items.length > 0}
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
                {#snippet icon()}<Glyph kind={type} />{/snippet}
                {#if !isLost}
                  <Button kind="ghost" disabled={restore.busy} onclick={() => restore.run(uri)}>
                    {t("Restore")}
                  </Button>
                {/if}
              </Row>
            {/each}
          </Rows>
          {#if items.length === limit}
            <div class="p-3 text-center">
              <Button onclick={() => (limit += PAGE * 2)}>{t("Show more")}</Button>
            </div>
          {/if}
        {:else}
          <p class="text-muted">{t("Nothing here")}</p>
        {/if}
        {#if waiting > 0}
          <p class="mt-3.5 max-w-lg text-small text-muted">
            {t(
              "{n} more were deleted together with others from their source. They return when it is collected again and still has them.",
              { n: count(waiting) },
            )}
          </p>
        {/if}
      </Section>
    {/if}
  </div>
</main>
