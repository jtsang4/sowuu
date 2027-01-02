<!-- A titled part of a page. -->
<script lang="ts">
  import type { Snippet } from "svelte";
  import SubjectScope from "./SubjectScope.svelte";

  interface Props {
    title: string;
    hint?: string;
    action?: Snippet;
    children?: Snippet;
  }
  const { title, hint, action, children }: Props = $props();
  const headingId = $props.id();
</script>

<section class="mt-11 first:mt-0">
  <div class="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
    <div class="min-w-0">
      <h2 id={headingId} class="wide text-lead font-semibold">{title}</h2>
      {#if hint}<p class="mt-0.5 max-w-lg text-muted">{hint}</p>{/if}
    </div>
    {#if action}
      <SubjectScope subject={{ id: headingId, text: () => title }}>
        {@render action()}
      </SubjectScope>
    {/if}
  </div>
  {#if children}<div class="mt-3.5">{@render children()}</div>{/if}
</section>
