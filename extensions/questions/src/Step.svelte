<!-- What "Do it" does, letter by letter. Nobody agrees to what they cannot see. -->
<script lang="ts">
  import { Button, t } from "@sowuu/ui";
  import { isScript } from "./question.ts";
  import type { Step } from "./question.ts";

  const { step, busy, agree }: { step: Step; busy: boolean; agree?: () => void } = $props();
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
  {#if !agree}<p class="label">{t("This was proposed")}</p>{/if}
  {#if step.words}<p class="words">{step.words}</p>{/if}
  {#if exact}
    <blockquote>{exact}</blockquote>
  {/if}
  {#if values.length > 0}
    <dl>
      {#each values as { name, value } (name)}
        <dt>{name}</dt>
        <dd>{value}</dd>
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
