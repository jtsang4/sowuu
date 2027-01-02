<!-- What an agent does after "Do it", or what the person does themselves, letter by letter. -->
<script lang="ts">
  import type { ViewerProps } from "@sowuu/sdk/ui";
  import { Button, t } from "@sowuu/ui";
  import { isScript } from "./question.ts";
  import type { Act } from "./question.ts";

  interface Props {
    act: Act;
    host: ViewerProps["host"];
    busy: boolean;
    isAgreed: boolean;
    isChanged?: boolean;
    isPrimary?: boolean;
    /** Fold full path, extra fields, and rights note behind the card's Details toggle. */
    folded?: boolean;
    /** Agrees to the step, or says that the person has done their part. Absent once it is decided. */
    onclick?: () => void;
    /** Whether somebody would do the step. Unknown at first. */
    runs?: boolean;
    /** Name of the remote computer where this program lives, when not this device. */
    device?: string;
  }
  const {
    act,
    host,
    busy,
    isAgreed,
    isChanged = false,
    isPrimary = true,
    folded = false,
    onclick,
    runs,
    device,
  }: Props = $props();
  const { step, yours } = $derived(act);
  const script = $derived(step && isScript(step) ? step : undefined);
  /**
   * Content that an option names, by title, because a path says nothing. The step holds only for the version that was
   * there when it was asked.
   */
  const uses = $derived(
    Object.keys(script?.uses ?? {}).filter((used) => used.startsWith("sowuu://")),
  );
  const plain = (address: string) => {
    try {
      return decodeURIComponent(address).normalize();
    } catch {
      return address.normalize();
    }
  };
  /** It can be a path on any device or an address, which can leave out the space. */
  function isAt(value: string, uri: string): boolean {
    const path = value
      .replace(/^"(.*)"$/, "$1")
      .replaceAll("\\", "/")
      .replace(/\/(index\.md)?$/, "");
    const address = plain(uri).slice("sowuu://".length);
    const given = path.startsWith("sowuu://") ? plain(path) : path.normalize();
    return `/${given}`.endsWith(`/${address}`) || `personal/${given}` === address;
  }
  const named = $derived(Promise.all(uses.map((uri) => host.read(uri).catch(() => null))));
  const values = $derived(
    Object.entries((script ?? yours)?.input ?? {}).map(([name, value]) => ({
      name,
      value: typeof value === "string" ? value : JSON.stringify(value),
    })),
  );
  const means = $derived(step && !isScript(step) ? step.with : undefined);
  const exact = $derived(step && isScript(step) ? undefined : (step ?? yours)?.text);
  const words = $derived((step ?? yours)?.words);

  const programName = $derived.by(() => {
    if (!script) {
      if (!means) return "";
      return device
        ? t("with {program} on {device}", { program: means.name, device })
        : t("with {program}", { program: means.name });
    }
    const [skill, ...rest] = script.script.split("/");
    if (rest.length) {
      const params = { script: rest.at(-1)!, skill: skill! };
      return device
        ? t("with {script} of {skill} on {device}", { ...params, device })
        : t("with {script} of {skill}", params);
    }
    return device
      ? t("with {program} on {device}", { program: script.script, device })
      : t("with {program}", { program: script.script });
  });

  let isCopied = $state(false);
  async function copy(text: string) {
    await navigator.clipboard.writeText(text);
    isCopied = true;
  }
</script>

<section>
  {#if yours}
    <p class="label">{onclick ? t("For you to do") : t("This was for you to do")}</p>
  {:else if !onclick}
    <p class="label">
      {isChanged
        ? t("Original proposal")
        : isAgreed
          ? t("You agreed to this")
          : t("This was proposed")}
    </p>
  {/if}
  {#if words}<p class="words">{words}</p>{/if}
  {#if exact}
    <blockquote>{exact}</blockquote>
  {/if}
  {#if values.length > 0}
    <dl>
      {#each values as { name, value } (name)}
        {const used = $derived(uses.find((uri) => isAt(value, uri)))}
        <dt>{name}</dt>
        <dd>
          {#if used}
            {#await named}
              …
            {:then found}
              {const content = $derived(found.find((item) => item?.uri === used))}
              {#if content}<a href={content.uri}>{content.title}</a>{:else}{value}{/if}
            {/await}
          {:else}
            {value}
          {/if}
        </dd>
      {/each}
    </dl>
  {/if}
  {#if programName}<p class="label program-name">{programName}</p>{/if}
  {#if yours?.missing}
    <p class="missing">
      {t(
        "Your agent can’t do this now: {program} was not found on the computer where this was asked.",
        {
          program: yours.missing,
        },
      )}
    </p>
  {/if}
  {#if onclick || exact}
    <div class="controls">
      {#if onclick && yours}
        <Button kind="primary" disabled={busy} {onclick}>{t("Done")}</Button>
      {:else if onclick && runs === false}
        <!-- Without somebody who does it, a click would only look like one. -->
        <p class="label">
          {t("“Do it” appears here once your agent may go on from answers. See below.")}
        </p>
      {:else if onclick}
        <Button kind={isPrimary ? "primary" : "plain"} disabled={busy || !runs} {onclick}>
          {t("Do it")}
        </Button>
      {/if}
      {#if exact}
        <Button kind="ghost" onclick={() => copy(exact)}>
          {isCopied ? t("Copied") : t("Copy")}
        </Button>
      {/if}
    </div>
  {/if}
  {#if !folded}
    {#if onclick && !yours && runs !== false}
      <p class="label program-name">
        {means
          ? t(
              "Your agent does this once with {program}. It gets full access for it and may make a mistake.",
              { program: means.name },
            )
          : t("Run this script once with these exact values.")}
      </p>
    {/if}
    {#if script || means?.path}
      <p class="program">{device ? `${device} · ` : ""}{script?.script ?? means?.path}</p>
    {/if}
  {/if}
</section>

<style>
  section {
    padding: 12px 14px;
    border-radius: 9px;
    background: var(--sunken);
    box-shadow: inset 0 0 0 1px var(--line);
    user-select: text;
    overflow-wrap: anywhere;
  }
  .label,
  dt {
    color: var(--muted);
    font-size: 12px;
    line-height: 17px;
  }
  a {
    color: var(--accent);
  }
  a:hover {
    text-decoration: underline;
  }
  .words {
    font-weight: 500;
  }
  blockquote,
  dd {
    white-space: pre-wrap;
  }
  blockquote {
    margin: 8px 0 0;
    padding-left: 12px;
    border-left: 2px solid var(--line-strong);
  }
  .missing,
  .program-name {
    margin-top: 8px;
  }
  .missing {
    color: var(--muted);
  }
  .controls {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 12px;
    margin-top: 12px;
  }
  .label + .words {
    margin-top: 4px;
  }
  dl {
    display: grid;
    grid-template-columns: max-content minmax(0, 1fr);
    gap: 4px 14px;
    margin-top: 8px;
  }
  dt {
    line-height: 19px;
  }
  .program {
    margin-top: 8px;
    color: var(--faint);
    font-family: var(--mono);
    font-size: 11px;
    line-height: 16px;
  }
</style>
