<!-- What is still missing before context follows the user everywhere. Disappears when done. -->
<script lang="ts">
  import { ChevronRight } from "@lucide/svelte";
  import { Glyph, Row, Rows, t } from "@sowuu/ui";
  import { live } from "./core.svelte.ts";
  import { chosen } from "./chosen.svelte.ts";
  import BringFolder from "./BringFolder.svelte";
  import { navigation } from "./navigation.svelte.ts";

  const { empty }: { empty: boolean } = $props();
  const subscriptions = live("listSubscriptions");
  const status = live("status");

  const steps = $derived(
    subscriptions.data && status.data
      ? ([
          {
            done: subscriptions.data.length > 0,
            icon: "agent-session",
            title: t("Bring in the conversations you already have with agents"),
            detail: t(
              "Claude Code, Codex and others, from this device. They stay readable after the agent deletes them.",
            ),
            section: "sources",
          },
          {
            done: status.data.spaces.length > 0,
            icon: "home",
            title: t("Connect your other devices"),
            detail: t("Through a server of your own that only sees encrypted content."),
            section: "sync",
          },
        ] as const)
      : [],
  );
  const open = $derived(empty ? steps.filter((step) => !step.done) : []);
  const hasFolder = $derived(
    (empty || chosen.folder) && status.data && !status.data.paused && !status.data.policy.mirror,
  );
  let bringing = $state(false);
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
          () => (bringing = true),
        )}
      {/if}
    </Rows>
  </div>
{/if}

{#if bringing}
  <BringFolder onclose={() => (bringing = false)} />
{/if}
