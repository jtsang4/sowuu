<script lang="ts">
  import { Button, locale, Logo, provideContent, t } from "@sowuu/ui";
  import { app, live, onResourceChange, sayError } from "./core.svelte.ts";
  import { content } from "./extensions.svelte.ts";
  import { navigation } from "./navigation.svelte.ts";
  import Toasts from "./Toasts.svelte";
  import Welcome from "./Welcome.svelte";
  import Workspace from "./Workspace.svelte";

  $effect(() => app.follow());
  const types = live("types", () => (app.state.phase === "ready" ? undefined : null));
  provideContent({
    ...content,
    creation(of) {
      const type = types.data?.find(({ id }) => id === of);
      return type?.create ? { title: type.title, input: type.create.input } : undefined;
    },
  });

  /** Times without a zone are read where the person is, also by devices that are somewhere else. */
  let reported: string | undefined;
  let isReporting = false;
  const zoneHere = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
  async function here() {
    // A window that somebody else uses in the background does not say where the person is.
    if (app.state.phase !== "ready" || !document.hasFocus()) return;
    if (isReporting || reported === zoneHere()) return;
    isReporting = true;
    try {
      let zone: string;
      // One at a time, so that a slow report cannot arrive after the one that follows it.
      do {
        zone = reported = zoneHere();
        await window.sowuu.call("here", { zone, language: locale });
      } while (zone !== zoneHere() && document.hasFocus());
    } catch {
      // A background process from before an update does not know it.
      reported = undefined;
    } finally {
      isReporting = false;
    }
  }
  $effect(() => {
    reported = undefined;
    void here();
    // A report from another device can arrive while this window still has focus.
    return onResourceChange(() => (reported = undefined));
  });

  /** Links work the same wherever they are: in texts, in extension pages and in the app itself. */
  function followLink(event: MouseEvent) {
    const link = (event.target as Element).closest?.("a[href]");
    if (!link) return;
    event.preventDefault();
    const href = link.getAttribute("href") as string;
    if (href.startsWith("sowuu://")) navigation.open(href);
    else void window.sowuu.openLink(href);
  }
</script>

<svelte:window onfocus={here} onpointerdown={here} onkeydown={here} />
<svelte:document onclick={followLink} />

{#if app.state.phase === "ready"}
  <Workspace />
{:else if app.state.phase === "new"}
  <Welcome defaults={app.state} />
{:else if app.state.phase === "failed"}
  <div class="drag flex h-full flex-col items-center justify-center gap-3 px-10 text-center">
    <Logo size={44} />
    <h1 class="wide mt-3 text-title font-semibold">{t("Sowuu could not start")}</h1>
    <p class="no-drag max-w-lg text-muted select-text">{sayError(app.state.message)}</p>
    <Button onclick={() => location.reload()}>{t("Try again")}</Button>
  </div>
{:else}
  <div class="drag flex h-full items-center justify-center">
    <span class="enter [animation-delay:300ms]"><Logo size={44} motion="busy" /></span>
  </div>
{/if}
<Toasts />
