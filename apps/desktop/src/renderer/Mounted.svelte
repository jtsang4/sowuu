<!-- An element that an extension fills. Its mistakes stay inside. -->
<script lang="ts" generics="P">
  import type { Mount } from "@sowuu/sdk/ui";
  import { t } from "@sowuu/ui";
  import type { Attachment } from "svelte/attachments";
  import type { Snippet } from "svelte";
  import { untrack } from "svelte";

  interface Props {
    mount: Mount<P>;
    props: P;
    /** Shown instead when the extension fails. */
    fallback?: Snippet;
    onfailure?: () => void;
  }
  const { mount, props, fallback, onfailure }: Props = $props();
  let failure = $state<string | null>(null);

  function fail(error: unknown): void {
    console.error(error);
    failure = (error as Error).message;
    onfailure?.();
  }

  const fill =
    (create: Mount<P>): Attachment<HTMLElement> =>
    (target) => {
      try {
        let mounted = untrack(() => create(target, props));
        let first = true;
        $effect(() => {
          const next = props;
          if (first) {
            first = false;
            return;
          }
          untrack(() => {
            try {
              if (mounted.update) return mounted.update(next);
              mounted.destroy();
              target.replaceChildren();
              mounted = create(target, next);
            } catch (error) {
              // What it drew before belongs to another version.
              fail(error);
            }
          });
        });
        return () => mounted.destroy();
      } catch (error) {
        fail(error);
        return undefined;
      }
    };
</script>

{#if failure === null}
  <div class="contents" {@attach fill(mount)}></div>
{:else if fallback}
  {@render fallback()}
{:else}
  <p class="p-10 text-danger select-text">
    {t("This page failed: {message}", { message: failure })}
  </p>
{/if}
