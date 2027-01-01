<!--
  A resource that its type puts on the Overview, with all that it takes to respond: what it says, and its actions. One
  click is enough, or one sentence.
-->
<script lang="ts">
  import { Ellipsis } from "@lucide/svelte";
  import type { OverviewItem } from "@sowuu/core/core";
  import type { Field, Values } from "@sowuu/sdk";
  import { Button, Dialog, FieldsForm, Glyph, Markdown, Menu, Problem, t } from "@sowuu/ui";
  import { untrack } from "svelte";
  import { call, live, Task } from "./core.svelte.ts";
  import { draftOf, keepDraft } from "./drafts.ts";
  import { extensionUi, viewerProps } from "./extensions.svelte.ts";
  import { end } from "./moments.ts";
  import Mounted from "./Mounted.svelte";
  import { navigation } from "./navigation.svelte.ts";
  import { possible } from "./possible.ts";
  import { textBelowTitle } from "./resource.ts";
  import { toast } from "./toasts.svelte.ts";

  interface Props {
    item: OverviewItem;
    /** Something on the page has just changed or moved, so a click can be meant for what was there before. */
    moving: boolean;
  }
  const { item, moving }: Props = $props();
  const heading = $props.id();
  const { uri, title } = $derived(item);
  const isA = (id: string) => item.type === id || item.type.startsWith(`${id}/`);
  const types = live("types");
  const type = $derived(types.data?.find(({ id }) => isA(id)));
  const viewer = $derived(extensionUi.viewers.find((v) => isA(v.type)));
  const text = $derived(textBelowTitle(item));

  /** The name of the input, if one sentence is all that an action takes. */
  function sentenceOf(input: Record<string, Field> = {}): string | null {
    const [only, ...others] = Object.entries(input);
    const isText = only && ["string", "text"].includes(only[1].type);
    return isText && others.length === 0 ? only[0] : null;
  }
  const actions = $derived(possible(type?.actions ?? {}, item.meta));
  const spoken = $derived(actions.find(([, { input }]) => sentenceOf(input) !== null));
  const others = $derived(actions.filter((action) => action !== spoken));
  const FIRST = 3;

  /** The action in the dialog, and the version that was there when it opened. */
  let asking = $state<{ name: string; seen: string } | null>(null);
  const asked = $derived(asking ? type?.actions[asking.name] : undefined);
  const draft = $derived(`${uri}#sentence`);
  const kept = untrack(() => draftOf(draft));
  let sentence = $state(kept?.text ?? "");
  /** The version that they had in front of them while they wrote. */
  let answered = $state(kept?.base ?? untrack(() => item.revision));
  function keep(typed: string) {
    sentence = typed;
    answered = item.revision;
    keepDraft(draft, typed ? { base: item.revision, text: typed } : null);
  }

  const act = new Task(
    async (action: string, seen: string, input?: Values) => {
      // If another device or an agent was faster, nobody agrees to what they have not seen.
      const result = await call("act", { target: uri, action, input, actor: "desktop", seen });
      asking = null;
      if (result.tentative) toast(t("Offline. Another device may have been first."));
      else if (result.message) toast(t(result.message));
    },
    { inForm: true },
  );
  const choose = (name: string) => {
    const seen = item.revision;
    if (Object.keys(type?.actions[name]?.input ?? {}).length > 0) asking = { name, seen };
    else void act.run(name, seen);
  };
  async function say(event?: SubmitEvent) {
    event?.preventDefault();
    const field = sentenceOf(spoken?.[1].input);
    if (!spoken || !field || !sentence.trim() || act.busy) return;
    await act.run(spoken[0], answered, { [field]: sentence.trim() });
    // After a refusal they look at it again, and the same words can still be right.
    if (act.error) answered = item.revision;
    else keep("");
  }
  function onkeydown(event: KeyboardEvent & { currentTarget: HTMLTextAreaElement }) {
    // While somebody chooses a character, Enter takes it.
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    void say();
  }

  /**
   * A letter of fifteen lines with a question above it is shown whole. What is longer is cut off, so that the next one
   * is not far. Then there is no action but to see the rest: nobody agrees to what they have not seen in full. The
   * height is measured all the time, so this also holds when a picture or a new version makes it longer.
   */
  const TALL = 560;
  let height = $state(0);
  let all = $state(false);
  const isCut = $derived(!all && height > TALL);

  /** A viewer shows more than the text, so without it nobody knows what an action is about. */
  let isBroken = $state(false);
  const ui = $derived(type ? extensionUi.stateOf(type.extension) : "loading");
  const isPartial = $derived(isBroken || ui === "failed");
  const isSoon = $derived(item.date !== null && item.date.time - Date.now() < 24 * 3_600_000);
</script>

<article class="rounded-xl bg-raised px-5 pt-4 pb-4.5 shadow-raised" aria-labelledby={heading}>
  <div class="flex items-center gap-2 text-small text-muted">
    <Glyph kind={item.type} size={14} />
    <span class="flex-1">{type ? t(type.title) : ""}</span>
    {#if item.date}
      <span class={isSoon ? "font-medium text-warn" : undefined}>
        {item.date.overdue
          ? t("Overdue since {time}", { time: end(item.date) })
          : t("Until {time}", { time: end(item.date) })}
      </span>
    {/if}
  </div>
  <h2 id={heading} class="mt-1.5 text-heading font-semibold text-balance">
    <button type="button" class="text-left hover:underline" onclick={() => navigation.open(uri)}>
      {title}
    </button>
  </h2>
  {#if viewer || text.trim()}
    <div
      class={["mt-1.5 overflow-hidden select-text", isCut && "cut"]}
      style:max-height={isCut ? `${TALL}px` : undefined}
    >
      <div bind:clientHeight={height}>
        {#if viewer}
          <Mounted
            mount={viewer.mount}
            props={viewerProps(viewer, item)}
            fallback={plain}
            onfailure={() => (isBroken = true)}
          />
        {:else}
          {@render plain()}
        {/if}
      </div>
    </div>
  {/if}
  <div class="mt-4 flex flex-wrap items-start gap-2">
    {#if isCut}
      <Button onclick={() => (all = true)}>{t("Show all of it")}</Button>
    {:else if isPartial}
      <p class="basis-full text-warn">
        {t("Something here cannot be shown, so no button is offered.")}
      </p>
    {:else}
      {#each others.slice(0, FIRST) as [name, action] (name)}
        <Button
          disabled={act.busy || moving || ui === "loading"}
          title={action.description && t(action.description)}
          onclick={() => choose(name)}
        >
          {t(action.title)}
        </Button>
      {/each}
    {/if}
    {#if spoken}
      {const [, action] = $derived(spoken)}
      {const field = $derived(Object.values(action.input ?? {})[0])}
      <form class="flex min-w-60 flex-1 items-start gap-2" onsubmit={say}>
        <textarea
          rows="1"
          class="sentence field"
          aria-label={t(action.title)}
          placeholder={t(field?.label ?? action.title)}
          value={sentence}
          oninput={(event) => keep(event.currentTarget.value)}
          {onkeydown}
        ></textarea>
        <Button type="submit" disabled={act.busy || !sentence.trim()}>{t(action.title)}</Button>
      </form>
    {/if}
    {#if others.length > FIRST && !isCut && !isPartial && ui !== "loading"}
      <Menu
        label={t("More")}
        items={others
          .slice(FIRST)
          .map(([name, action]) => ({ label: t(action.title), run: () => choose(name) }))}
      >
        <Ellipsis size={16} strokeWidth={1.6} />
      </Menu>
    {/if}
    {#if actions.length === 0 && !isCut}
      <Button onclick={() => navigation.open(uri)}>{t("Show")}</Button>
    {/if}
  </div>
  {#if !asked}
    <div class="mt-2 empty:hidden"><Problem text={act.error} /></div>
  {/if}
</article>

{#snippet plain()}
  {#if text.trim()}<Markdown {text} {uri} />{/if}
{/snippet}

{#if asked?.input && asking}
  {const { name, seen } = $derived(asking)}
  <Dialog title={t(asked.title)} onclose={() => (asking = null)}>
    <FieldsForm
      fields={asked.input}
      submit={t(asked.title)}
      busy={act.busy}
      error={act.error}
      onsubmit={(input) => act.run(name, seen, input)}
    />
  </Dialog>
{/if}

<style>
  .cut {
    mask-image: linear-gradient(#000 85%, transparent);
  }
  .sentence {
    min-height: 28px;
    height: auto;
    max-height: 140px;
    padding-block: 4px;
    field-sizing: content;
    resize: none;
  }
</style>
