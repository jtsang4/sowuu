<!-- Scopes a subject heading ID to a snippet (such as a section's action slot). -->
<script lang="ts">
  import type { Snippet } from "svelte";
  import { provideSubject, type Subject } from "./subject.ts";

  const { subject, children }: { subject: Subject; children: Snippet } = $props();
  provideSubject({
    get id() {
      return subject.id;
    },
    text: () => subject.text?.(),
  });
</script>

{@render children()}
