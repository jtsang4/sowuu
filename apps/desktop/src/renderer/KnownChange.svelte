<!--
  What changed in the page that every agent knows, until the user has seen it. It is news, or a request if it happened
  during work that nobody watched: then no agent gets it before they approve.
-->
<script lang="ts">
  import type { KnowingAgents } from "@sowuu/core/core";
  import { ago, Button, Section, t } from "@sowuu/ui";
  import { actorName } from "./changes.svelte.ts";
  import { call, Task } from "./core.svelte.ts";
  import { navigation } from "./navigation.svelte.ts";

  interface Props {
    known: KnowingAgents;
    /** Something on the page has just moved, so a click can be meant for what was there before. */
    moving: boolean;
  }
  const { known, moving }: Props = $props();
  const { page } = $derived(known);
  const change = $derived(page?.change);
  const device = $derived(known.devices.find(({ id }) => id === change?.device));
  const by = $derived([actorName(change?.actor), device?.name].filter(Boolean).join(" @ "));

  const lines = $derived([
    ...(change?.removed ?? []).map((text) => ({ text, isNew: false })),
    ...(change?.added ?? []).map((text) => ({ text, isNew: true })),
  ]);
  const accept = new Task((revision: string) => call("acceptNote", { revision }));
  const undo = new Task((revision: string) => call("undoNote", { revision, actor: "desktop" }));
</script>

{#if page && change}
  {const { revision, waiting, deleted, time } = $derived(change)}
  <div
    class={["min-w-0", waiting ? "rounded-xl bg-raised px-5 pt-4 pb-4.5 shadow-raised" : "mt-5"]}
  >
    <Section
      title={waiting ? t("Review changes to your page") : t("Your page changed")}
      hint={
        waiting
          ? t("Your agents will use the changes to “{title}” only after you approve them.", {
              title: page.title,
            })
          : t("Your agents will read the updated “{title}” in their next session.", {
              title: page.title,
            })
      }
    >
      {#snippet action()}
        <div class="flex gap-2">
          <Button kind="ghost" disabled={moving} onclick={() => void undo.run(revision)}>
            {t("Undo")}
          </Button>
          <Button disabled={moving} onclick={() => void accept.run(revision)}>
            {waiting ? t("Approve changes") : t("Seen")}
          </Button>
        </div>
      {/snippet}
      {#if deleted}
        <p class="text-muted">{t("This page is deleted")}</p>
      {:else}
        <ul class="max-h-72 overflow-y-auto whitespace-pre-wrap wrap-anywhere">
          {#each lines as { text, isNew }, index (index)}
            <li class={["flex gap-2.5", !isNew && "text-muted"]}>
              <span class="font-mono text-faint" aria-label={isNew ? t("New") : t("Before")}>
                {isNew ? "+" : "−"}
              </span>
              <span class={["min-w-0 select-text", !isNew && "line-through"]}>{text}</span>
            </li>
          {/each}
        </ul>
      {/if}
      <p class="mt-2 text-small text-faint">
        {[by, ago(time)].filter(Boolean).join(" · ")}
        {#if !deleted}
          ·
          <button
            type="button"
            class="text-accent hover:underline"
            onclick={() => navigation.open(page.uri)}
          >
            {t("Show the page")}
          </button>
        {/if}
      </p>
    </Section>
  </div>
{/if}
