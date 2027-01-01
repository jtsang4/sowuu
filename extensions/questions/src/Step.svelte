<!-- What "Do it" does, letter by letter. Nobody agrees to what they cannot see. -->
<script lang="ts">
  import type { ViewerProps } from "@sowuu/sdk/ui";
  import { Button, t } from "@sowuu/ui";
  import { isScript } from "./question.ts";
  import type { Step } from "./question.ts";

  interface Props {
    step: Step;
    host: ViewerProps["host"];
    busy: boolean;
    isAgreed: boolean;
    agree?: () => void;
  }
  const { step, host, busy, isAgreed, agree }: Props = $props();
  /**
   * Content that an option names, by title, because a path says nothing. The step holds only for the version that was
   * there when it was asked.
   */
  const uses = $derived(
    Object.keys((isScript(step) && step.uses) || {}).filter((used) => used.startsWith("sowuu://")),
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
    isScript(step)
      ? Object.entries(step.input).map(([name, value]) => ({
          name,
          value: typeof value === "string" ? value : JSON.stringify(value),
        }))
      : [],
  );
  const exact = $derived(isScript(step) ? undefined : step.text);

  let isCopied = $state(false);
  async function copy(text: string) {
    await navigator.clipboard.writeText(text);
    isCopied = true;
  }
</script>

<section>
  {#if !agree}
    <p class="label">{isAgreed ? t("You agreed to this") : t("This was proposed")}</p>
  {/if}
  {#if step.words}<p class="words">{step.words}</p>{/if}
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
  {#if isScript(step)}<p class="program">{step.script}</p>{/if}
  {#if agree || exact}
    <div class="controls">
      {#if agree}
        <Button kind="primary" disabled={busy} onclick={agree}>{t("Do it")}</Button>
        <p class="label">
          {isScript(step)
            ? t("Run this script once with these exact values.")
            : t("Your agent gets full access for this step, once. It may make a mistake.")}
        </p>
      {/if}
      {#if exact}
        <Button kind="ghost" onclick={() => copy(exact)}>
          {isCopied ? t("Copied") : t("Copy")}
        </Button>
      {/if}
    </div>
  {/if}
</section>

<style>
  section {
    padding: 12px 14px;
    border-radius: 9px;
    background: var(--sunken);
    box-shadow: inset 0 0 0 1px var(--line);
    user-select: text;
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
    overflow-wrap: anywhere;
  }
  blockquote {
    margin: 8px 0 0;
    padding-left: 12px;
    border-left: 2px solid var(--line-strong);
  }
  .controls {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-top: 12px;
  }
  .controls .label {
    flex: 1;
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
