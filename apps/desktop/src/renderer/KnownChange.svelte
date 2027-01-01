<!-- What changed in the page that every agent knows, until the user has seen it. News, and never a request. -->
<script lang="ts">
  import { ago, Button, count, Section, t } from "@sowuu/ui";
  import { call, live, Task } from "./core.svelte.ts";
  import { navigation } from "./navigation.svelte.ts";

  const known = live("agents");
  const note = $derived(known.data?.note);
  const change = $derived(note?.change);
  const device = $derived(known.data?.devices.find(({ id }) => id === change?.device));
  const by = $derived([change?.actor, device?.name].filter(Boolean).join(" @ "));

  const MOST = 6;
  const lines = $derived([
    ...(change?.removed ?? []).map((text) => ({ text, isNew: false })),
    ...(change?.added ?? []).map((text) => ({ text, isNew: true })),
  ]);
  const accept = new Task((revision: string) => call("acceptNote", { revision }));
  const undo = new Task((revision: string) => call("undoNote", { revision, actor: "desktop" }));
</script>

{#if note && change}
  {const { revision, waiting, deleted, time } = $derived(change)}
  <div class="mt-9">
    <Section
      title={waiting ? t("Not yet known to your agents") : t("Your agents know something new")}
      hint={
        waiting
          ? t(
              "“{title}” changed while nobody was there. Your agents get this only if you want it.",
              {
                title: note.title,
              },
            )
          : t("“{title}” changed, and it counts from their next session on.", { title: note.title })
      }
    >
      {#snippet action()}
        <div class="flex gap-2">
          <Button kind="ghost" onclick={() => void undo.run(revision)}>{t("Undo")}</Button>
          <Button onclick={() => void accept.run(revision)}>
            {waiting ? t("Let them know") : t("Seen")}
          </Button>
        </div>
      {/snippet}
      {#if deleted}
        <p class="text-muted">{t("This page is deleted")}</p>
      {:else}
        <ul>
          {#each lines.slice(0, MOST) as { text, isNew }, index (index)}
            <li class={["flex gap-2.5", !isNew && "text-muted"]}>
              <span class="font-mono text-faint" aria-label={isNew ? t("New") : t("Before")}>
                {isNew ? "+" : "−"}
              </span>
              <span class={["min-w-0 select-text", !isNew && "line-through"]}>{text}</span>
            </li>
          {/each}
        </ul>
        {#if lines.length > MOST}
          <p class="mt-1 text-muted">
            {t("{n} more lines", { n: count(lines.length - MOST) })}
          </p>
        {/if}
      {/if}
      <p class="mt-2 text-small text-faint">
        {[by, ago(time)].filter(Boolean).join(" · ")}
        {#if !deleted}
          ·
          <button
            type="button"
            class="text-accent hover:underline"
            onclick={() => navigation.open(note.uri)}
          >
            {t("Show the page")}
          </button>
        {/if}
      </p>
    </Section>
  </div>
{/if}
