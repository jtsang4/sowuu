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
  import { extensionUi } from "./extensions.svelte.ts";
  import { end } from "./moments.ts";
  import Mounted from "./Mounted.svelte";
  import { navigation } from "./navigation.svelte.ts";
  import { possible } from "./possible.ts";
  import { textBelowTitle } from "./resource.ts";
  import { toast } from "./toasts.svelte.ts";

  const { item }: { item: OverviewItem } = $props();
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

  let asking = $state<string | null>(null);
  const asked = $derived(asking === null ? undefined : type?.actions[asking]);
  const draft = $derived(`${uri}#sentence`);
  let sentence = $state(untrack(() => draftOf(draft)?.text ?? ""));
  function keep(typed: string) {
    sentence = typed;
    keepDraft(draft, typed ? { base: item.revision, text: typed } : null);
  }

  const act = new Task(
    async (action: string, input?: Values) => {
      const result = await call("act", { target: uri, action, input, actor: "desktop" });
      asking = null;
      if (result.tentative) toast(t("Offline. Another device may have been first."));
      else if (result.message) toast(t(result.message));
    },
    { inForm: true },
  );
  const choose = (name: string) => {
    if (Object.keys(type?.actions[name]?.input ?? {}).length > 0) asking = name;
    else void act.run(name);
  };
  async function say(event?: SubmitEvent) {
    event?.preventDefault();
    const field = sentenceOf(spoken?.[1].input);
    if (!spoken || !field || !sentence.trim() || act.busy) return;
    await act.run(spoken[0], { [field]: sentence.trim() });
    if (!act.error) keep("");
  }
  function onkeydown(event: KeyboardEvent & { currentTarget: HTMLTextAreaElement }) {
    // While somebody chooses a character, Enter takes it.
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    void say();
  }

  /** What is longer is cut off, so that the next one is in view. */
  const TALL = 220;
  let height = $state(0);
  let all = $state(false);
  const isCut = $derived(!all && height > TALL + 60);
  const isSoon = $derived(item.until !== null && item.until - Date.now() < 24 * 3_600_000);
</script>

<article class="rounded-xl bg-raised px-5 pt-4 pb-4.5 shadow-raised" aria-labelledby={heading}>
  <div class="flex items-center gap-2 text-small text-muted">
    <Glyph kind={item.type} size={14} />
    <span class="flex-1">{type ? t(type.title) : ""}</span>
    {#if item.until !== null}
      <span class={isSoon ? "font-medium text-warn" : undefined}>
        {t("Until {time}", { time: end(item.until) })}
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
            props={{ host: viewer.host, resource: item }}
            fallback={plain}
          />
        {:else}
          {@render plain()}
        {/if}
      </div>
    </div>
    {#if isCut}
      <Button kind="ghost" class="-ml-2.5" onclick={() => (all = true)}>
        {t("Show all of it")}
      </Button>
    {/if}
  {/if}
  <div class="mt-4 flex flex-wrap items-start gap-2">
    {#each others.slice(0, FIRST) as [name, action] (name)}
      <Button
        disabled={act.busy}
        title={action.description && t(action.description)}
        onclick={() => choose(name)}
      >
        {t(action.title)}
      </Button>
    {/each}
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
    {#if others.length > FIRST}
      <Menu
        label={t("More")}
        items={others
          .slice(FIRST)
          .map(([name, action]) => ({ label: t(action.title), run: () => choose(name) }))}
      >
        <Ellipsis size={16} strokeWidth={1.6} />
      </Menu>
    {/if}
    {#if actions.length === 0}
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
  <Dialog title={t(asked.title)} onclose={() => (asking = null)}>
    <FieldsForm
      fields={asked.input}
      submit={t(asked.title)}
      busy={act.busy}
      error={act.error}
      onsubmit={(input) => act.run(asking as string, input)}
    />
  </Dialog>
{/if}

<style>
  .cut {
    mask-image: linear-gradient(#000 70%, transparent);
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
