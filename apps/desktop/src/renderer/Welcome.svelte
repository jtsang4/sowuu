<script lang="ts">
  import { Button, count, Labeled, locale, Logo, Problem, t, Tabs } from "@sowuu/ui";
  import { untrack } from "svelte";
  import type { AppState } from "../bridge.ts";
  import { PROBLEMS } from "@sowuu/core/messages";
  import { chosen } from "./chosen.svelte.ts";
  import { app, Task } from "./core.svelte.ts";

  const { defaults }: { defaults: AppState & { phase: "new" } } = $props();
  let mode = $state<"start" | "join">("start");
  let useRecovery = $state(false);
  let root = $state(untrack(() => defaults.defaultRoot));
  let name = $state(untrack(() => defaults.defaultName));
  let invite = $state("");
  let server = $state("");
  const setUp = new Task(
    async () => {
      const code = invite.trim();
      if (mode === "join" && !useRecovery && !code) {
        throw new Error(
          t("This is not a complete invitation. Copy it again from the other device."),
        );
      }
      const join = useRecovery
        ? { recovery: { server: server.trim().replace(/\/+$/, ""), code } }
        : { invite: code };
      app.setupProgress = null;
      try {
        await window.sowuu.setUp({ root, name, ...(mode === "join" && join) });
      } catch (error) {
        chosen.folder ||= (error as Error).message === PROBLEMS.nonempty;
        throw error;
      } finally {
        app.setupProgress = null;
      }
    },
    { inForm: true },
  );
  const received = $derived.by(() => {
    const progress = mode === "join" ? app.setupProgress : null;
    if (progress?.total !== undefined && progress.total > 0) {
      return t("Receiving {received} of {total}…", {
        received: count(progress.received),
        total: count(progress.total),
      });
    }
    if (progress && progress.received > 0) {
      return t("Receiving {received}…", { received: count(progress.received) });
    }
    return null;
  });
  const other = locale.startsWith("zh")
    ? ({ id: "en", name: "English" } as const)
    : ({ id: "zh-CN", name: "简体中文" } as const);
  const choose = async () => {
    root = (await window.sowuu.chooseDirectory()) ?? root;
    setUp.error = null;
  };
</script>

<div class="flex h-full">
  <div class="stage drag hidden w-[46%] flex-col justify-between p-12 text-white sm:flex">
    <svg class="field-of-cores" aria-hidden="true">
      <pattern id="cores" width="28" height="28" patternUnits="userSpaceOnUse">
        <circle cx="14" cy="14" r="1.4" fill="#93a5ff" />
      </pattern>
      <rect width="100%" height="100%" fill="url(#cores)" />
    </svg>
    <span class="mark relative"><Logo size={148} motion="turn" /></span>
    <p
      aria-hidden="true"
      class="wide enter relative text-display font-semibold text-balance whitespace-pre-line [animation-delay:250ms]"
    >
      {t("Agents change. Your files stay.")}
    </p>
  </div>
  <div class="drag flex flex-1 flex-col overflow-y-auto bg-paper p-6 sm:p-10">
    <div class="mb-4 flex shrink-0 items-center justify-between gap-2 sm:justify-end">
      <span class="sm:hidden"><Logo size={28} /></span>
      <Button
        kind="ghost"
        lang={other.id}
        onclick={() => void window.sowuu.prefer({ language: other.id })}
      >
        {other.name}
      </Button>
    </div>
    <div class="flex flex-1 items-center justify-center">
      <form
        class="no-drag enter w-full max-w-sm [animation-delay:120ms]"
        oninput={() => (setUp.error = null)}
        onsubmit={(event) => {
          event.preventDefault();
          void setUp.run();
        }}
      >
        <h1 class="wide mb-4 text-title font-semibold text-balance sm:sr-only">
          {t("Agents change. Your files stay.")}
        </h1>
        <Tabs
          label={t("Setup method")}
          value={mode}
          onchange={(value) => (mode = value)}
          items={[
            ["start", t("Start here")],
            ["join", t("Join my other devices")],
          ]}
        />
        <p class="mt-5 text-lead text-muted">
          {mode === "start"
            ? t("Ordinary files on this device, ready for you and your agents.")
            : t("Everything you have elsewhere arrives here, and changes flow both ways.")}
        </p>
        <div class="mt-6 space-y-5">
          {#if mode === "join"}
            {#if useRecovery}
              <Labeled label={t("Server address")}>
                <input
                  required
                  type="url"
                  bind:value={server}
                  placeholder="https://sync.example.com"
                  class="field"
                />
              </Labeled>
            {/if}
            <Labeled
              label={useRecovery ? t("Recovery code") : t("Invitation")}
              hint={
                useRecovery
                  ? undefined
                  : t(
                      "On a connected device, open Settings, Sync, and choose Add a device, or run sowuu invite.",
                    )
              }
            >
              <textarea
                required
                rows={useRecovery ? 1 : 3}
                bind:value={invite}
                placeholder={useRecovery ? "" : "sowuu-invite-…"}
                class="field font-mono text-small"
              ></textarea>
            </Labeled>
            <Button
              kind="ghost"
              class="-mx-2.5 -mt-2"
              onclick={() => ((useRecovery = !useRecovery), (invite = ""), (setUp.error = null))}
            >
              {useRecovery ? t("Use an invitation instead") : t("Use a recovery code instead")}
            </Button>
          {/if}
          <div class="flex flex-wrap items-end gap-2">
            <div class="min-w-[min(12rem,100%)] flex-1">
              <Labeled label={t("Sowuu folder")}>
                <input required bind:value={root} class="field" />
              </Labeled>
            </div>
            <Button class="h-[31px]" onclick={choose}>{t("Choose…")}</Button>
          </div>
          <Labeled label={t("Name of this device")}>
            <input required bind:value={name} class="field" />
          </Labeled>
        </div>
        <div class="mt-5 empty:hidden"><Problem text={setUp.error} /></div>
        <Button kind="primary" type="submit" class="mt-7 h-9 w-full" disabled={setUp.busy}>
          {setUp.busy ? t("Setting up…") : mode === "join" ? t("Join") : t("Create")}
        </Button>
        <!-- Not in the button, whose text fades while it cannot be pressed. -->
        <div role="status">
          <p class="mt-3 text-center text-muted tabular-nums empty:hidden">{received}</p>
        </div>
      </form>
    </div>
  </div>
</div>

<style>
  .stage {
    position: relative;
    overflow: hidden;
    background:
      radial-gradient(
        circle at 114px 138px,
        rgb(84 104 255 / 62%),
        rgb(68 88 255 / 22%) 32%,
        transparent 62%
      ),
      linear-gradient(#151a28, #07090d);
  }
  .field-of-cores {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    opacity: 0.6;
    mask: radial-gradient(circle at 114px 138px, black, transparent 78%);
  }
  .mark {
    margin: 16px 0 0 -8px;
    --accent-fill: #fff;
    color: #93a5ff;
  }
</style>
