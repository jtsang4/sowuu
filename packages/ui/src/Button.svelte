<script lang="ts" module>
  /** At most one `primary` in view. `ghost` for actions that repeat on every row. */
  export type ButtonKind = "primary" | "plain" | "ghost" | "danger";

  const KINDS: Record<ButtonKind, string> = {
    primary:
      "bg-accent-fill text-on-accent shadow-[inset_0_1px_0_rgb(255_255_255/18%),0_1px_2px_rgb(20_30_120/30%)] enabled:hover:brightness-110",
    plain: "bg-raised shadow-raised enabled:hover:bg-[linear-gradient(var(--hover),var(--hover))]",
    ghost: "text-muted enabled:hover:bg-hover enabled:hover:text-ink",
    danger:
      "bg-raised text-danger shadow-raised enabled:hover:bg-[linear-gradient(var(--hover),var(--hover))]",
  };
</script>

<script lang="ts">
  import type { HTMLButtonAttributes } from "svelte/elements";
  import { getSubject } from "./subject.ts";

  const {
    kind = "plain",
    class: extra,
    children,
    id: givenId,
    "aria-label": ariaLabel,
    "aria-labelledby": ariaLabelledby,
    ...rest
  }: HTMLButtonAttributes & { kind?: ButtonKind } = $props();
  const subject = getSubject();
  const ownId = $props.id();
  const id = $derived(givenId ?? (subject && !ariaLabel && !ariaLabelledby ? ownId : undefined));
  const labelledby = $derived(
    ariaLabelledby ?? (subject && !ariaLabel ? `${id} ${subject.id}` : undefined),
  );
</script>

<button
  type="button"
  {id}
  aria-label={ariaLabel}
  aria-labelledby={labelledby}
  {...rest}
  class={[
    "no-drag inline-flex min-h-7 max-w-full shrink-0 items-center justify-center gap-1.5 rounded-[7px] px-2.5 py-1 text-center font-medium transition-[background-color,color,filter,scale] duration-120 enabled:active:scale-[0.98] disabled:opacity-45",
    KINDS[kind],
    extra,
  ]}
>
  {@render children?.()}
</button>
