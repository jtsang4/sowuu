<!-- What is still missing before context follows the user everywhere. Disappears when done. -->
<script lang="ts">
  import { ChevronRight } from "@lucide/svelte";
  import { Glyph, Row, Rows, t } from "@sowuu/ui";
  import { live } from "./core.svelte.ts";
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
  const open = $derived(steps.filter((step) => !step.done));
</script>

{#if open.length > 0 && (empty || open.length === steps.length)}
  <div class="enter mt-8">
    <Rows>
      {#each open as step (step.section)}
        <button
          type="button"
          onclick={() => navigation.go({ name: "settings", section: step.section })}
          class="flex w-full items-center text-left transition-colors duration-120 hover:bg-hover"
        >
          <span class="min-w-0 flex-1">
            <Row title={step.title} detail={step.detail}>
              {#snippet icon()}<Glyph kind={step.icon} size={18} />{/snippet}
            </Row>
          </span>
          <ChevronRight size={15} class="mr-4 text-faint" />
        </button>
      {/each}
    </Rows>
  </div>
{/if}
