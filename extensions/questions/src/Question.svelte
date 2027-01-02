<script lang="ts">
  import type { ViewerProps } from "@sowuu/sdk/ui";
  import { Button, getSubject, Markdown, now, Problem, t } from "@sowuu/ui";
  import { ANSWER, inOrder, readAnswer, RESULT } from "./answer.ts";
  import { agreedIn, LONGEST, troubleIn, troubleText, workingIn } from "./changes.ts";
  import { askedIn, isOver, isScript, partOf, storedIn } from "./question.ts";
  import type { Asked } from "./question.ts";
  import Said from "./Said.svelte";
  import Step from "./Step.svelte";

  const {
    host,
    resource,
    markdown,
    sourceRuns,
    onOverview = false,
    sourceDevice,
  }: ViewerProps = $props();
  const subject = getSubject();
  const uid = $props.id();
  const { uri, meta } = $derived(resource);
  const asked = $derived(askedIn(resource));
  const agreed = $derived(agreedIn(resource));
  const trouble = $derived(troubleIn(resource));
  const isOpen = $derived(meta.status === "open");
  const isMissed = $derived(isOpen && isOver(meta));
  const isLeft = $derived(meta.hasNext === true);
  const isChanged = $derived(Boolean(agreed?.change));
  const isChangedAndSent = $derived(
    isChanged && meta.consent === "given" && (meta.status === "done" || meta.status === "answered"),
  );
  const canAnswer = $derived(meta.status !== "withdrawn" && !isMissed);
  const canChange = $derived(
    isOpen && !isMissed && Boolean(asked?.step) && meta.consent === "asked" && sourceRuns === true,
  );
  const programOf = (s?: Asked["step"]) => (s ? (isScript(s) ? s.script : s.with.name) : null);
  let knownProgram = $state(false);
  $effect(() => {
    const id = onOverview ? programOf(asked?.step) : null;
    const current = uri;
    knownProgram = false;
    if (id)
      void host.list("question").then((all) => {
        if (uri === current)
          knownProgram = all.some(
            (q) =>
              q.uri !== current &&
              q.meta.consent === "given" &&
              programOf(storedIn(q)?.step) === id,
          );
      });
  });
  const compactStep = $derived(
    Boolean(
      onOverview && isOpen && !isMissed && asked?.step && !isChanged && !trouble && knownProgram,
    ),
  );
  const foldOtherwise = $derived(
    onOverview && isOpen && !isMissed && Boolean(resource.body.trim()),
  );
  const waitsOpen = $derived(
    isOpen && !isMissed && !asked?.step && (isLeft ? sourceRuns === false : !asked?.yours),
  );
  let detailsOpen = $derived((void uri, false));

  const progress = $derived.by(() => {
    if (isMissed) return t("It is too late for an answer. Nothing was done.");
    switch (meta.status) {
      case "answered":
        // The app says above this whether somebody goes on with what is left.
        if (!isLeft) {
          return asked?.yours
            ? t("Answered.")
            : t("Answered. An agent sees it the next time it works.");
        }
        if (meta.consent === "given") return t("The step is done.");
        return sourceRuns === false
          ? t("Answered. An agent sees it the next time it works.")
          : undefined;
      case "agreed":
        return isOver(meta)
          ? t("Your approval expired before the step began.")
          : isChanged
            ? t("In progress")
            : undefined;
      case "blocked":
        return t(
          "A follow-up question could not be saved. Reply to continue, or choose “Dismiss”.",
        );
      case "done":
        if (resource.files.some(({ path }) => RESULT.test(path))) return t("Done");
        return asked?.yours
          ? t("Answered.")
          : t("Answered. An agent sees it the next time it works.");
      case "doing": {
        const working = workingIn(resource);
        if (working && now() - Date.parse(working.time) > LONGEST) {
          return working.kind === "step"
            ? t("This has been running for too long and may have stopped.")
            : t("Automatic work has been running for too long and may have stopped.");
        }
        if (working?.kind === "step") {
          return isChanged ? t("In progress") : t("It is being done now.");
        }
        return t("An agent goes on from here now.");
      }
      case "withdrawn":
        return t("Nobody has to answer this any more.");
      default:
        return "";
    }
  });

  /** About whom or what, by title, because an address says nothing. */
  const decodePart = (part: string) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  };
  const encodePath = (path: string) =>
    path
      .split("/")
      .map((part) =>
        encodeURIComponent(part).replace(
          /[!'()*]/g,
          (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase(),
        ),
      )
      .join("/");
  const places = $derived.by(() => {
    const { about } = meta;
    const all = (Array.isArray(about) ? about : []).filter((a) => typeof a === "string");
    return Promise.all(
      all.map(async (address) => {
        const { place, part } = partOf(address);
        const found = await host.read(place);
        const decoded = part ? decodePart(part) : undefined;
        const file = part
          ? (found?.files.find((f) => f.path === part || f.path === decoded)?.path ?? decoded)
          : undefined;
        const href = file ? `${place}/${encodePath(file)}` : place;
        const title = found?.title ?? t("Something that was deleted");
        const name = file?.replace(/^.*\//, "").replace(/\.md$/, "");
        return { address, href, title: name ? `${title} › ${name}` : title };
      }),
    );
  });
  /** What an agent asked after the answer. It counts more than what the agent says about it. */
  const next = $derived.by(async () => {
    if (!resource.files.some(({ path }) => RESULT.test(path))) return [];
    const all = await host.list("question");
    return all.filter((question) => question.meta.from === uri);
  });
  const said = $derived.by(async () => {
    const files = resource.files.map((f) => f.path).filter((f) => ANSWER.test(f) || RESULT.test(f));
    const all = files.map(async (file) => {
      const text = await host.readFile(resource, file);
      return text === null ? [] : [readAnswer(file, text)];
    });
    const warning = isOpen && trouble ? troubleText(trouble) : null;
    const list = inOrder((await Promise.all(all)).flat());
    const last = list.at(-1);
    if (last && RESULT.test(last.file) && last.text === warning) list.pop();
    return list;
  });

  /** The one button of what is offered. What the person did themselves is an answer like any other. */
  const decide = $derived.by(() => {
    if (!isOpen || isMissed) return undefined;
    if (asked.yours) return () => choose(t("Done"));
    return asked.step && meta.consent === "asked" ? () => choose() : undefined;
  });

  let busy = $state(false);
  let error = $state<string | null>(null);
  /** The reply that was entered without saying what it is. Each press is another one, so that it is announced again. */
  let asksHow = $state.raw<{ text: string } | null>(null);
  let typed = $state<Record<string, string>>({});
  const readDraft = (target: string) => {
    try {
      const stored = localStorage.getItem(`draft:${target}#sentence`);
      return stored ? ((JSON.parse(stored) as { text?: string }).text ?? "") : "";
    } catch {
      return "";
    }
  };
  const writeDraft = (target: string, text: string) => {
    try {
      if (text) localStorage.setItem(`draft:${target}#sentence`, JSON.stringify({ text }));
      else localStorage.removeItem(`draft:${target}#sentence`);
    } catch {
      // Ignore storage limits.
    }
  };
  const reply = $derived(typed[uri] ?? readDraft(uri));
  function onReplyInput(value: string) {
    typed[uri] = value;
    writeDraft(uri, value);
  }
  async function choose(text?: string) {
    busy = true;
    error = null;
    try {
      const { message } =
        text === undefined ? await host.act(uri, "agree") : await host.act(uri, "answer", { text });
      if (message) host.toast(message);
    } catch (failure) {
      ({ message: error } = failure as Error);
    } finally {
      busy = false;
    }
  }
  async function submitReply(withChange: boolean, event?: SubmitEvent) {
    event?.preventDefault();
    const text = reply.trim();
    if (!text || busy) return;
    busy = true;
    error = null;
    try {
      const { message } = withChange
        ? await host.act(uri, "agree", { change: text })
        : await host.act(uri, "answer", { text });
      onReplyInput("");
      if (message) host.toast(message);
    } catch (failure) {
      ({ message: error } = failure as Error);
    } finally {
      busy = false;
    }
  }
  function onReplyKeydown(event: KeyboardEvent) {
    // Enter submits a plain answer only, never consent. Where these words could also be a yes with a change, a plain
    // answer would bring the same card back later, so the person says which of the two they mean.
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    if (canChange && reply.trim() && !busy) asksHow = { text: uri + reply };
    else void submitReply(false);
  }
</script>

{#if asked}
  <div class="question">
    {#if progress}<p class="progress">{progress}</p>{/if}
    {#await said then list}
      {#if list.length > 0}<Said {list} {uri} />{/if}
    {/await}
    {#if trouble && isOpen}
      <div class="trouble" role="alert">
        {#if trouble.kind === "unknown"}
          <p>
            {t(
              "This was begun, and nobody knows whether it was done. Look whether it was, before you let it be done again.",
            )}
          </p>
        {:else if trouble.kind === "refused"}
          <p>{t("This was not done.")}</p>
        {:else if trouble.kind === "changed"}
          <p>
            {#if trouble.what === "script"}
              {t(
                "Not done, because the program that does this was updated. What it sends is the same.",
              )}
            {:else if trouble.what === "page"}
              {t("Not done, because a page it names changed after you agreed.")}
            {:else if trouble.what === "file"}
              {t("Not done, because a file it uses changed after you agreed.")}
            {:else}
              {t(
                "This was not done, because something in it changed after you agreed. Look at it again.",
              )}
            {/if}
          </p>
        {:else}
          <p>
            {t(
              "This was not done, because somebody changed the file of this question. Look at it again.",
            )}
          </p>
        {/if}
        {#if trouble.text}<p class="why">{t(trouble.text)}</p>{/if}
      </div>
    {/if}

    {#if resource.body.trim()}
      <Markdown {...markdown} text={resource.body} {uri} complete />
    {/if}

    {#if (asked.step || asked.yours) && !isChangedAndSent}
      <Step
        act={asked}
        {host}
        {busy}
        isAgreed={meta.consent === "given"}
        {isChanged}
        folded={compactStep && !detailsOpen}
        isPrimary={!(canChange && reply.trim())}
        onclick={decide}
        runs={sourceRuns}
        device={sourceDevice}
      />
    {/if}

    {#if isOpen && !isMissed}
      <Problem text={error} />
      {#if asked.step && (!compactStep || detailsOpen)}
        <p class="other">{t("Other answers won’t approve this step.")}</p>
      {:else if asked.yours && asked.choices?.length}
        <p class="other">{t("Or instead:")}</p>
      {/if}
      {#if asked.choices?.length}
        <div class="choices">
          {#each asked.choices as choice (choice)}
            <Button disabled={busy} onclick={() => choose(choice)}>{choice}</Button>
          {/each}
        </div>
      {/if}
      {#if !foldOtherwise || detailsOpen}
        <p class="otherwise">
          {t("Without an answer: {otherwise}", { otherwise: asked.otherwise })}
        </p>
      {/if}
    {/if}

    {#await places then list}
      {#if (onOverview && (compactStep || foldOtherwise)) || list.length > 0}
        <p class="about">
          {#if onOverview}
            <button
              id="{uid}-details"
              type="button"
              class="quiet"
              aria-expanded={detailsOpen}
              aria-labelledby={subject ? `${uid}-details ${subject.id}` : undefined}
              onclick={() => (detailsOpen = !detailsOpen)}
            >
              {list.length > 0 ? t("Details · {n}", { n: list.length }) : t("Details")}
            </button>
          {:else}
            {t("To look it up:")}
          {/if}
          {#if !onOverview || detailsOpen}
            {#each list as { address, href, title } (address)}<a {href}>{title}</a>{/each}
          {/if}
        </p>
      {/if}
    {/await}

    {#await next then list}
      {#if list.length > 0}
        <p class="about">
          {t("Asked after that:")}
          {#each list as question (question.uri)}<a href={question.uri}>{question.title}</a>{/each}
        </p>
      {/if}
    {/await}

    {#if canAnswer}
      {#if !isOpen || isMissed}<Problem text={error} />{/if}
      <form class="reply" onsubmit={(event) => submitReply(false, event)}>
        <textarea
          id="{uid}-reply"
          rows="1"
          class="sentence"
          aria-label={t("Answer")}
          aria-labelledby={subject ? `${uid}-reply ${subject.id}` : undefined}
          placeholder={t("Your answer")}
          value={reply}
          oninput={(event) => onReplyInput(event.currentTarget.value)}
          onkeydown={onReplyKeydown}
        ></textarea>
        <div class="reply-actions">
          <Button type="submit" disabled={busy || !reply.trim()}>{t("Answer")}</Button>
          {#if canChange && reply.trim()}
            <Button kind="primary" disabled={busy} onclick={() => submitReply(true)}>
              {t("Do it with this change")}
            </Button>
          {/if}
        </div>
        {#if asksHow?.text === uri + reply && canChange && !busy}
          {#key asksHow}
            <p class="note how" role="alert">{t("Do it with this change, or only answer?")}</p>
          {/key}
        {/if}
      </form>
    {/if}

    {#if waitsOpen}
      <p class="note">{t("Your answer stays here. An agent sees it the next time it works.")}</p>
    {/if}
  </div>
{:else if resource.body.trim()}
  <!-- Somebody wrote the file by hand. -->
  <Markdown {...markdown} text={resource.body} {uri} complete />
{/if}

<style>
  .question {
    display: grid;
    gap: 12px;
  }
  .about {
    display: flex;
    flex-wrap: wrap;
    gap: 2px 10px;
    color: var(--muted);
    font-size: 12px;
    line-height: 17px;
  }
  .quiet {
    padding: 0;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    cursor: pointer;
  }
  .quiet:hover {
    color: var(--ink);
    text-decoration: underline;
  }
  a {
    color: var(--accent);
  }
  a:hover {
    text-decoration: underline;
  }
  .trouble {
    padding: 10px 14px;
    border-radius: 9px;
    background: var(--warn-soft);
    box-shadow: inset 0 0 0 1px var(--warn-line);
  }
  .why {
    margin-top: 4px;
    color: var(--muted);
    overflow-wrap: anywhere;
  }
  .choices {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    /* The outline of a button is outside of it, and a card cuts off what is outside of this. */
    padding: 1px;
  }
  .choices :global(button) {
    height: auto;
    min-height: 28px;
    max-width: 100%;
    white-space: normal;
    text-align: left;
    padding-block: 4px;
  }
  .other,
  .otherwise,
  .progress {
    color: var(--muted);
  }
  .note {
    color: var(--muted);
    font-size: 12px;
    line-height: 17px;
  }
  .reply {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: 8px;
  }
  .sentence {
    flex: 1 1 180px;
    min-width: 0;
    min-height: 28px;
    max-height: 140px;
    padding: 4px 10px;
    border-radius: var(--radius);
    background: var(--paper);
    color: var(--ink);
    box-shadow: inset 0 0 0 1px var(--line-strong);
    font: inherit;
    field-sizing: content;
    resize: none;
  }
  .sentence:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -1px;
  }
  .how {
    flex: 1 0 100%;
  }
  .reply-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    padding: 1px;
  }
</style>
