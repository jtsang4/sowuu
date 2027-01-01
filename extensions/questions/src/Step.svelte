<!-- What "Do it" does, letter by letter. Nobody agrees to what they cannot see. -->
<script lang="ts">
  import { Button, t } from "@sowuu/ui";
  import { isScript } from "./question.ts";
  import type { Step } from "./question.ts";

  const { step, isOpen }: { step: Step; isOpen: boolean } = $props();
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
  <p class="label">
    {#if isScript(step)}
      {isOpen ? t("Only “Do it” does this, exactly and once") : t("Exactly this was proposed")}
    {:else}
      {isOpen
        ? t("Only “Do it” lets an agent do this, once. It could deviate from it")
        : t("This was proposed")}
    {/if}
  </p>
  {#if step.words}<p class="words">{step.words}</p>{/if}
  {#if exact}
    <blockquote>{exact}</blockquote>
    <div class="copy">
      <Button kind="ghost" onclick={() => copy(exact)}>{isCopied ? t("Copied") : t("Copy")}</Button>
    </div>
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
    margin-top: 4px;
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
  .copy {
    margin: 6px 0 -6px -10px;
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
