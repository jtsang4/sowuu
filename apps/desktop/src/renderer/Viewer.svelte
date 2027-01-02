<!-- What an extension draws for a resource, together with the source that it offers to turn on. -->
<script lang="ts">
  import { matchesAmong, standingOf } from "@sowuu/core/dates";
  import type { TypeDefinition } from "@sowuu/sdk";
  import type { ViewerProps } from "@sowuu/sdk/ui";
  import type { Snippet } from "svelte";
  import { extensionUi, viewerProps } from "./extensions.svelte.ts";
  import Mounted from "./Mounted.svelte";
  import SourceOffer from "./SourceOffer.svelte";
  import { sourceState } from "./sourceState.svelte.ts";

  interface Props {
    viewer: (typeof extensionUi.viewers)[number];
    resource: ViewerProps["resource"];
    markdown: ViewerProps["markdown"];
    type: Pick<TypeDefinition, "date" | "inProgress"> | undefined;
    /** Everything is shown, so that the person can decide. */
    available: boolean;
    onOverview?: boolean;
    fallback: Snippet;
    onfailure: () => void;
  }
  const {
    viewer,
    resource,
    markdown,
    type,
    available,
    onOverview = false,
    fallback,
    onfailure,
  }: Props = $props();
  const { meta } = $derived(resource);
  const stateOf = sourceState(() => ({ extension: viewer.extension, offer: viewer.source, meta }));
  const state = $derived(stateOf());
  const isPast = $derived(type?.date && standingOf(meta, type.date).state === "past");
  const isOffered = $derived(
    available && !isPast && viewer.source && matchesAmong(meta, viewer.source.when ?? {}),
  );
  /** Nothing waits for the source yet. What there is to decide comes first. */
  const isBefore = $derived(
    type?.inProgress?.source !== undefined && !matchesAmong(meta, type.inProgress.source.when),
  );
  const remote = $derived(
    state.isKnown && !state.device?.here && state.name ? state.name : undefined,
  );
</script>

{#snippet offer()}
  <SourceOffer extension={viewer.extension} {state} {onOverview} {isBefore} />
{/snippet}

{#if isOffered && !isBefore}{@render offer()}{/if}
<Mounted
  mount={viewer.mount}
  props={viewerProps(viewer, resource, markdown, {
    sourceRuns: state.runs,
    onOverview,
    sourceDevice: remote,
  })}
  {fallback}
  {onfailure}
/>
{#if isOffered && isBefore}{@render offer()}{/if}
