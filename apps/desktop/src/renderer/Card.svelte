<!--
  A resource that its type puts on the Overview, with all that it takes to respond: what it says, and its actions. One
  click is enough, or one sentence.
-->
<script lang="ts">
  import { Ellipsis } from "@lucide/svelte";
  import type { OverviewItem } from "@sowuu/core/core";
  import type { Field, Values } from "@sowuu/sdk";
  import {
    Button,
    Dialog,
    FieldsForm,
    Glyph,
    imagesIn,
    Markdown,
    Menu,
    Problem,
    t,
  } from "@sowuu/ui";
  import { tick, untrack } from "svelte";
  import { call, live, Task } from "./core.svelte.ts";
  import { draftOf, keepDraft } from "./drafts.ts";
  import { extensionUi } from "./extensions.svelte.ts";
  import { kindNames } from "./kinds.svelte.ts";
  import Left from "./Left.svelte";
  import { looked } from "./looked.svelte.ts";
  import { moment } from "./moments.ts";
  import { navigation } from "./navigation.svelte.ts";
  import { forType, possible } from "./possible.ts";
  import { checkPictures, type Pictures, markdownOf } from "./resource.ts";
  import { toast } from "./toasts.svelte.ts";
  import { unsent } from "./turn.svelte.ts";
  import Until from "./Until.svelte";
  import Viewer from "./Viewer.svelte";

  interface Props {
    item: OverviewItem;
    /** Something on the page has just changed or moved, so a click can be meant for what was there before. */
    moving: boolean;
  }
  const { item, moving }: Props = $props();
  const heading = $props.id();
  const { uri, title } = $derived(item);
  const types = live("types");
  const type = $derived(forType(item.type, types.data, (type) => type.id));
  const viewer = $derived(forType(item.type, extensionUi.viewers, (viewer) => viewer.type));
  const content = $derived(markdownOf(item, true));
  const pictures = $derived(viewer ? [] : imagesIn(content.text, content));

  /** The name of the input, if one sentence is all that an action takes. */
  function sentenceOf(input: Record<string, Field> = {}): string | null {
    const [only, ...others] = Object.entries(input);
    const isText = only && ["string", "text"].includes(only[1].type);
    return isText && others.length === 0 ? only[0] : null;
  }
  const actions = $derived(possible(type?.actions ?? {}, item.meta, viewer?.actions));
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
    Object.assign(unsent, { text: typed, uri, title, revision: item.revision });
  }
  untrack(() => {
    if (kept) Object.assign(unsent, { text: kept.text, uri, title, revision: item.revision });
  });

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
    if (!spoken || !field || !sentence.trim() || act.busy || moving || unavailable) return;
    unsent.isBusy = true;
    await act.run(spoken[0], answered, { [field]: sentence.trim() });
    unsent.isBusy = false;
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
   * Leave room for a letter, and for controls and explanations when a viewer draws its own actions.
   * On a longer card the only action is to see the rest. Measure it continuously, since a picture or
   * a new version can make it longer while it is open.
   */
  const limit = $derived(viewer?.actions?.length ? 760 : 560);
  let height = $state(0);
  let picturesHeight = $state(0);
  let expanded = $state<string>();
  const isCut = $derived(
    expanded !== item.revision &&
      (viewer || content.text.trim() ? height : 0) + (pictures.length ? picturesHeight : 0) > limit,
  );
  let body = $state<HTMLElement>();
  async function expand() {
    expanded = item.revision;
    await tick();
    body?.focus();
  }

  /** A viewer shows more than the text, so without it nobody knows what an action is about. */
  let broken = $state<string>();
  const ui = $derived(type ? extensionUi.stateOf(type.extension) : "loading");

  /**
   * Small and below the actions, so that one can read and answer without scrolling. They belong to what is asked, so
   * nothing can be answered before all of them are there. A click shows one in full.
   */
  let pictureState = $state<Pictures>("loading");
  const watch = checkPictures((state) => (pictureState = state));
  let enlarged = $state.raw<{ src: string; alt: string } | null>(null);
  const isPartial = $derived(
    broken === item.revision || ui === "failed" || pictureState === "failed",
  );
  const isLoading = $derived(ui === "loading" || pictureState === "loading");
  const unavailable = $derived(isCut || isPartial || isLoading);
  const inertBody = $derived(isCut || (!!viewer && unavailable));
  /** A key clicks too. Not inert, because a screen reader begins to read what was just opened. */
  const refuse = (event: Event) => {
    if (!viewer || !moving) return;
    event.preventDefault();
    event.stopPropagation();
  };
  const nameOf = kindNames();
  const silence = new Task(async (target: string, name: string) => {
    await call("notify", { target, on: false });
    toast(t("Notifications muted for {kind}", { kind: name }));
  });
</script>

<article
  {@attach watch}
  tabindex="-1"
  class="min-w-0 wrap-anywhere rounded-xl bg-raised px-5 pt-4 pb-4.5 shadow-raised"
  aria-labelledby="{heading}-type {heading}"
>
  <div class="flex items-center gap-2 text-small text-muted">
    <Glyph kind={item.type} size={14} />
    <span id="{heading}-type" class="flex-1">{type ? t(type.title) : ""}</span>
    {#if item.date}<Until date={item.date} />{/if}
  </div>
  <h2
    id={heading}
    class="mt-1.5 text-heading font-semibold text-balance"
    {@attach looked.title(item.revision)}
  >
    <button
      type="button"
      aria-expanded="true"
      class="max-w-full text-left hover:underline"
      onclick={() => navigation.open(uri)}
    >
      {title}
    </button>
  </h2>
  {#if item.left?.isLate}
    <p class="mt-1.5"><Left left={item.left} /></p>
  {/if}
  {#if viewer || content.text.trim()}
    <div
      bind:this={body}
      tabindex="-1"
      inert={inertBody}
      aria-hidden={inertBody}
      onclickcapture={refuse}
      class={[
        "text mt-1.5 select-text outline-none",
        isCut ? "cut overflow-hidden" : "overflow-x-auto",
        viewer && moving && "pointer-events-none",
      ]}
      style:max-height={isCut ? `${limit}px` : undefined}
    >
      <div bind:clientHeight={height}>
        {#if viewer}
          {#key item.revision}
            <Viewer
              {viewer}
              resource={item}
              markdown={content}
              {type}
              available={!isPartial}
              onOverview
              fallback={plain}
              onfailure={() => (broken = item.revision)}
            />
          {/key}
        {:else}
          {@render plain()}
        {/if}
      </div>
    </div>
  {/if}
  <div class="mt-4 flex flex-wrap items-start gap-2">
    {#if isCut}
      <Button onclick={expand}>{t("Show all of it")}</Button>
    {:else if isPartial}
      <p class="basis-full text-warn">
        {t("Some details couldn’t be shown. Actions are unavailable.")}
      </p>
    {:else}
      {#each others.slice(0, FIRST) as [name, action] (name)}
        <Button
          disabled={act.busy || moving || isLoading}
          title={action.description && t(action.description)}
          onclick={() => choose(name)}
        >
          {t(action.title)}
        </Button>
      {/each}
    {/if}
    {#if spoken && !isCut && !isPartial}
      {const [, action] = $derived(spoken)}
      {const field = $derived(Object.values(action.input ?? {})[0])}
      <form class="flex min-w-0 flex-1 basis-60 items-start gap-2" onsubmit={say}>
        <textarea
          rows="1"
          readonly={moving}
          class="sentence field min-w-0"
          aria-label={t(action.title)}
          placeholder={t(field?.label ?? action.title)}
          value={sentence}
          oninput={(event) => keep(event.currentTarget.value)}
          {onkeydown}
        ></textarea>
        <Button type="submit" disabled={act.busy || moving || unavailable || !sentence.trim()}>
          {t(action.title)}
        </Button>
      </form>
    {/if}
    {#if others.length > FIRST && !unavailable && !moving && !act.busy}
      <Menu
        label={t("More")}
        items={others
          .slice(FIRST)
          .map(([name, action]) => ({ label: t(action.title), run: () => choose(name) }))}
      >
        <Ellipsis size={16} strokeWidth={1.6} />
      </Menu>
    {/if}
    {#if actions.length === 0 && !unavailable}
      <Button onclick={() => navigation.open(uri)}>{t("Show")}</Button>
    {/if}
  </div>
  {#if pictures.length > 0}
    <div class={["mt-4", isCut && "max-h-30 overflow-hidden"]} inert={isCut} aria-hidden={isCut}>
      <ul class="flex flex-wrap gap-2" bind:clientHeight={picturesHeight}>
        {#each pictures as { src, alt } (item.revision + src)}
          <li>
            <button
              type="button"
              class="block rounded-lg"
              aria-label={alt || t("Picture")}
              title={alt}
              onclick={() => (enlarged = { src, alt })}
            >
              <img {src} {alt} class="h-30 max-w-full rounded-lg object-contain" />
            </button>
          </li>
        {/each}
      </ul>
    </div>
  {/if}
  {#if !asked}
    <div class="mt-2 empty:hidden"><Problem text={act.error} /></div>
  {/if}
  {#if item.notified && type}
    {const { way, at, error } = $derived(item.notified)}
    {const kind = $derived(nameOf(type.id))}
    <p class="mt-3 text-small text-muted">
      <span class={[error && "text-warn"]}>
        {error
          ? t("{way} · Couldn’t send {time}. {reason}", {
              way: way ? t(way) : t("Desktop reminder"),
              time: moment(at),
              reason: t(error),
            })
          : way
            ? t("Sent to {way} {time}", { way: t(way), time: moment(at) })
            : t("Desktop reminder {time}", { time: moment(at) })}
      </span>
      {#if !item.notified.off}
        ·
        <button
          type="button"
          class="text-accent hover:underline"
          disabled={silence.busy}
          onclick={() => silence.run(type.id, kind)}
        >
          {t("Mute {kind}", { kind })}
        </button>
      {/if}
    </p>
  {/if}
</article>

{#snippet plain()}
  {#if content.text.trim()}<Markdown {...content} complete onlyText={!viewer} />{/if}
{/snippet}

{#if asked?.input && asking}
  {const { name, seen } = $derived(asking)}
  <Dialog title={t(asked.title)} onclose={() => (asking = null)}>
    <FieldsForm
      fields={asked.input}
      submit={t(asked.title)}
      busy={act.busy || moving || unavailable}
      error={act.error}
      onsubmit={(input) => !moving && !unavailable && act.run(name, seen, input)}
    />
  </Dialog>
{/if}

{#if enlarged}
  <Dialog title={enlarged.alt || title} wide onclose={() => (enlarged = null)}>
    <img src={enlarged.src} alt={enlarged.alt} class="mx-auto max-w-full" />
  </Dialog>
{/if}

<style>
  .cut {
    mask-image: linear-gradient(#000 85%, transparent);
  }
  /* Those in the text of a viewer stay where it puts them, and must not push its buttons out of the window either. */
  .text :global(.prose img) {
    max-height: 104px;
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
