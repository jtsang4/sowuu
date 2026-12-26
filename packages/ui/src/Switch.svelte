<script lang="ts">
  interface Props {
    checked: boolean;
    onchange: (on: boolean) => void;
    label: string;
  }
  const { checked, onchange, label }: Props = $props();
</script>

<button
  type="button"
  role="switch"
  aria-checked={checked}
  aria-label={label}
  onclick={() => onchange(!checked)}
  class="group flex h-[18px] w-[30px] shrink-0 rounded-full bg-line-strong p-0.5 transition-colors duration-200 aria-checked:bg-accent-fill"
>
  <span
    class="size-3.5 rounded-full bg-white shadow-[0_1px_2px_rgb(0_0_0/30%)] transition-transform duration-200 ease-out group-aria-checked:translate-x-3"
  ></span>
</button>
