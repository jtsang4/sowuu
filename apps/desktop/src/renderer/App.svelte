<script lang="ts">
  import { Button, locale, Logo, provideContent, t } from "@sowuu/ui";
  import { app, live, onResourceChange } from "./core.svelte.ts";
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
  let wanted: string | undefined;
  let reporting = false;
  let generation = 0;
  function here(interactive = false) {
    if (app.state.phase !== "ready" || (!interactive && !document.hasFocus())) return;
    const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
    if (!reporting && reported === timeZone) return;
    wanted = timeZone;
    if (!reporting) void flushHere();
  }
  /** Sends one report at a time so an earlier slow call cannot overwrite a later zone. */
  async function flushHere() {
    reporting = true;
    try {
      while (wanted !== undefined && app.state.phase === "ready") {
        const zone = wanted;
        wanted = undefined;
        const turn = ++generation;
        try {
          // A background process from before an update does not know it.
          await window.sowuu.call("here", { zone, language: locale });
          if (generation === turn) reported = zone;
        } catch {
          reported = undefined;
          break;
        }
      }
    } finally {
      reporting = false;
    }
  }
  $effect(() => {
    generation++;
    reported = undefined;
    here();
    // A report from another device can arrive while this window still has focus.
    return onResourceChange(() => {
      generation++;
      reported = undefined;
    });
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

<svelte:window
  onfocus={() => here(true)}
  onpointerdown={() => here(true)}
  onkeydown={() => here(true)}
/>
<svelte:document onclick={followLink} />

{#if app.state.phase === "ready"}
  <Workspace />
{:else if app.state.phase === "new"}
  <Welcome defaults={app.state} />
{:else if app.state.phase === "failed"}
  <div class="drag flex h-full flex-col items-center justify-center gap-3 px-10 text-center">
    <Logo size={44} />
    <h1 class="wide mt-3 text-title font-semibold">{t("Sowuu could not start")}</h1>
    <p class="no-drag max-w-lg text-muted select-text">{app.state.message}</p>
    <Button onclick={() => location.reload()}>{t("Try again")}</Button>
  </div>
{:else}
  <div class="drag flex h-full items-center justify-center">
    <span class="enter [animation-delay:300ms]"><Logo size={44} motion="busy" /></span>
  </div>
{/if}
<Toasts />
