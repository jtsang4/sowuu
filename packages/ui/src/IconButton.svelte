<script lang="ts">
  import type { HTMLButtonAttributes } from "svelte/elements";
  import { getSubject } from "./subject.ts";

  const {
    label,
    class: extra,
    children,
    id: givenId,
    "aria-labelledby": ariaLabelledby,
    ...rest
  }: HTMLButtonAttributes & { label: string } = $props();
  const subject = getSubject();
  const ownId = $props.id();
  const useSubject = $derived(Boolean(subject && !ariaLabelledby && subject.text?.() !== label));
  const id = $derived(givenId ?? (useSubject ? ownId : undefined));
  const labelledby = $derived(ariaLabelledby ?? (useSubject ? `${id} ${subject!.id}` : undefined));
</script>

<button
  type="button"
  {id}
  aria-label={label}
  aria-labelledby={labelledby}
  title={label}
  {...rest}
  class={[
    "no-drag inline-flex size-7 shrink-0 items-center justify-center rounded-[7px] text-muted transition-colors duration-120 enabled:hover:bg-hover enabled:hover:text-ink disabled:opacity-35",
    extra,
  ]}
>
  {@render children?.()}
</button>
