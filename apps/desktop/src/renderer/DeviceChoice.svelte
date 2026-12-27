<!-- Which of the user's devices do something. -->
<script lang="ts">
  import type { KnownDevice } from "@sowuu/core/core";
  import { t } from "@sowuu/ui";

  interface Props {
    question: string;
    hint?: string;
    devices: KnownDevice[];
    /** IDs. */
    chosen: string[];
    /** Only one of them can do it. */
    single?: boolean;
  }
  let { question, hint, devices, chosen = $bindable(), single = false }: Props = $props();
  const group = $props.id();

  const choose = (id: string, on: boolean) => {
    const others = single ? [] : chosen.filter((other) => other !== id);
    chosen = on ? [...others, id] : others;
  };
</script>

<fieldset>
  <legend class="font-medium">{question}</legend>
  {#if hint}<p class="mt-0.5 text-small text-muted">{hint}</p>{/if}
  <div class="mt-2.5 divide-y divide-line overflow-hidden rounded-lg border border-line">
    {#each devices as { id, name, here } (id)}
      <label class="flex items-center gap-3 px-3.5 py-2.5 transition-colors hover:bg-hover">
        <input
          type={single ? "radio" : "checkbox"}
          name={group}
          class="accent-accent-fill"
          checked={chosen.includes(id)}
          onchange={(event) => choose(id, event.currentTarget.checked)}
        />
        <span class="min-w-0 flex-1 truncate">{name}</span>
        {#if here}<span class="text-small text-muted">{t("This device")}</span>{/if}
      </label>
    {/each}
  </div>
</fieldset>
