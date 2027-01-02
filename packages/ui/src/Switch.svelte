<script lang="ts">
  import { getSubject } from "./subject.ts";

  interface Props {
    checked: boolean;
    onchange: (on: boolean) => void;
    label: string;
    disabled?: boolean;
  }
  const { checked, onchange, label, disabled = false }: Props = $props();
  const subject = getSubject();
  const ownId = $props.id();
  const useSubject = $derived(Boolean(subject && subject.text?.() !== label));
</script>

<button
  type="button"
  id={useSubject ? ownId : undefined}
  role="switch"
  aria-checked={checked}
  aria-label={label}
  aria-labelledby={useSubject ? `${ownId} ${subject!.id}` : undefined}
  {disabled}
  onclick={() => onchange(!checked)}
  class="group flex h-[18px] w-[30px] shrink-0 rounded-full bg-line-strong p-0.5 transition-colors duration-200 enabled:aria-checked:bg-accent-fill disabled:cursor-default disabled:opacity-40"
>
  <span
    class="size-3.5 rounded-full bg-white shadow-[0_1px_2px_rgb(0_0_0/30%)] transition-transform duration-200 ease-out group-aria-checked:translate-x-3"
  ></span>
</button>
