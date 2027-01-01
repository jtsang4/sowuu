<!-- What is still missing before context follows the user everywhere. Disappears when done. -->
<script lang="ts">
  import { ChevronRight } from "@lucide/svelte";
  import { count, Glyph, Row, Rows, t } from "@sowuu/ui";
  import { live } from "./core.svelte.ts";
  import { chosen } from "./chosen.svelte.ts";
  import { navigation } from "./navigation.svelte.ts";

  const { empty, onbring }: { empty: boolean; onbring: () => void } = $props();
  const subscriptions = live("listSubscriptions");
  const sources = live("sources");
  const status = live("status");

  /** What the extensions that are on can bring in, in the words of each. */
  const offers = $derived(
    Object.values(
      Object.groupBy(
        sources.data?.filter((s) => !s.notifies && !s.startsAgent && !s.setup) ?? [],
        ({ extension }) => extension,
      ),
    ).map((items) => {
      const [first, ...others] = items!;
      if (others.length === 0) return t(first!.title);
      return t("{kind}: {name} and {n} more", {
        kind: t(first!.extensionTitle),
        name: t(first!.title),
        n: count(others.length),
      });
    }),
  );

  const steps = $derived(
    subscriptions.data && status.data
      ? [
          ...(subscriptions.data.length === 0 && offers.length > 0
            ? [
                {
                  icon: "other",
                  title: t("Bring in what you have elsewhere"),
                  detail: offers.join(" · "),
                  section: "automatic" as const,
                },
              ]
            : []),
          ...(status.data.spaces.length === 0
            ? [
                {
                  icon: "home",
                  title: t("Connect your other devices"),
                  detail: t("Through a server of your own that only sees encrypted content."),
                  section: "sync" as const,
                },
              ]
            : []),
        ]
      : [],
  );
  const open = $derived(empty ? steps : []);
  const hasFolder = $derived(
    (empty || chosen.folder) && status.data && !status.data.paused && !status.data.policy.mirror,
  );
</script>

{#snippet step(
  { icon: kind, title, detail }: { icon: string; title: string; detail: string },
  onclick: () => void,
)}
  <button
    type="button"
    {onclick}
    class="flex w-full items-center text-left transition-colors duration-120 hover:bg-hover"
  >
    <span class="min-w-0 flex-1">
      <Row {title} {detail}>
        {#snippet icon()}<Glyph {kind} size={18} />{/snippet}
      </Row>
    </span>
    <ChevronRight size={15} class="mr-4 text-faint" />
  </button>
{/snippet}

{#if open.length > 0 || hasFolder}
  <div class="enter mt-8">
    <Rows>
      {#each open as item (item.section)}
        {@render step(item, () => navigation.go({ name: "settings", section: item.section }))}
      {/each}
      {#if hasFolder}
        {@render step(
          {
            icon: "note",
            title: t("Bring in a folder that you already keep"),
            detail: t("Notes, scans or anything else. Its files stay as they are."),
          },
          onbring,
        )}
      {/if}
    </Rows>
  </div>
{/if}
