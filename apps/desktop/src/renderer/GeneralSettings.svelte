<!-- How the app looks and runs on this device. -->
<script lang="ts">
  import { Button, Row, Rows, Section, Switch, t, Tabs } from "@sowuu/ui";
  import type { Preferences } from "../bridge.ts";
  import { app, call, live, Task } from "./core.svelte.ts";
  import { kindNames } from "./kinds.svelte.ts";
  import { textOf } from "./troubles.ts";

  const status = live("status");
  const chosen = $derived(app.preferences);
  const prefer = new Task((change: Partial<Preferences>) => window.sowuu.prefer(change));

  const notifications = live("notifications");
  const nameOf = kindNames();
  const undo = new Task((target: string, on: boolean) => call("notify", { target, on: !on }));

  /** `undefined` until it is known. */
  let starts = $state<boolean | null | undefined>();
  const ask = async () => (starts = await window.sowuu.startsWithSystem());
  const look = new Task(ask, { inForm: true });
  void look.run();
  const start = new Task(async (on: boolean) => {
    // At once, because the system takes a moment.
    starts = on;
    await window.sowuu.setStartsWithSystem(on).finally(ask);
  });

  let inTerminal = $state<boolean | null>(null);
  const terminal = new Task(async () => (inTerminal = await window.sowuu.inTerminal()), {
    inForm: true,
  });
  void terminal.run();
  const directory = window.sowuu.cli.replace(/[\\/][^\\/]+$/, "");

  let newest = $state.raw<{ version: string; url: string } | null>(null);
  const check = new Task(async () => (newest = await window.sowuu.newestVersion()));
  const version = $derived(status.data?.version);
  const isNewest = $derived(newest?.version === version);
</script>

<Section title={t("Interface")}>
  <Rows>
    <Row title={t("Language")}>
      <Tabs
        value={chosen.language}
        onchange={(language) => prefer.run({ language })}
        items={[
          ["system", t("System")],
          ["en", "English"],
          ["zh-CN", "简体中文"],
        ]}
      />
    </Row>
    <Row title={t("Appearance")}>
      <Tabs
        value={chosen.appearance}
        onchange={(appearance) => prefer.run({ appearance })}
        items={[
          ["system", t("System")],
          ["light", t("Light")],
          ["dark", t("Dark")],
        ]}
      />
    </Row>
    <Row title={t("Size")}>
      <Tabs
        value={String(chosen.scale)}
        onchange={(scale) => prefer.run({ scale: Number(scale) })}
        items={[
          ["0.9", "90%"],
          ["1", "100%"],
          ["1.1", "110%"],
          ["1.25", "125%"],
        ]}
      />
    </Row>
  </Rows>
</Section>
<Section
  title={t("Notifications")}
  hint={
    status.data?.automaticPause
      ? t("Notifications are paused with automatic runs.")
      : t("Sowuu reminds you about unseen items 4 hours ahead, or at 20:00 to avoid waking you.")
  }
>
  <Rows>
    <Row
      title={t("On this computer")}
      detail={
        window.sowuu.platform === "darwin"
          ? t("While you’re using this computer and Sowuu is running, even with the window closed")
          : t("While you’re using this computer and Sowuu is open")
      }
    />
    {#each notifications.data?.ways ?? [] as { id, title, enabled, params, collectors } (id)}
      {const content = $derived(
        params.shows === "all"
          ? t("Title, deadline and text")
          : params.shows === "nothing"
            ? t("Deadline only")
            : t("Title and deadline"),
      )}
      {const active = $derived(collectors.some((c) => !c.stopped))}
      {const stopped = $derived(collectors.find((c) => c.stopped)?.stopped)}
      <Row
        title={t(title)}
        detail={
          !enabled
            ? t("Paused")
            : !collectors.length
              ? t("No sending device")
              : !active && stopped
                ? textOf(stopped)
                : content + " · " + t("Usually 10 minutes later, between 07:00 and 22:00")
        }
      />
    {/each}
    {#each notifications.data?.rules ?? [] as { path, on } (path)}
      {const kind = $derived(nameOf(path))}
      <Row title={on ? t("Always include {kind}", { kind }) : t("Muted · {kind}", { kind })}>
        <Button disabled={undo.busy} onclick={() => undo.run(path, on)}>{t("Undo")}</Button>
      </Row>
    {/each}
  </Rows>
</Section>
<Section title={t("In the background")}>
  <Rows>
    <Row
      title={t("Start when I log in")}
      error={look.error}
      detail={
        starts === null
          ? t("Only an installed app can start with the system")
          : t("Collects and syncs after a restart, even if this window stays closed")
      }
    >
      {#if starts !== null && !look.error}
        <Switch checked={starts ?? false} label={t("Start when I log in")} onchange={start.run} />
      {/if}
    </Row>
  </Rows>
</Section>
{#if inTerminal !== null || terminal.error}
  <Section title={t("Command line")}>
    <Rows>
      <Row
        title={t("Use sowuu in a terminal")}
        error={terminal.error}
        detail={
          inTerminal
            ? t("Every new terminal window has the command")
            : t("Add {directory} to PATH, so that a terminal finds the command", { directory })
        }
      />
    </Rows>
  </Section>
{/if}
<Section title={t("About")}>
  <Rows>
    <Row
      title="Sowuu {version ?? ''}"
      detail={
        newest === null
          ? undefined
          : isNewest
            ? t("This is the newest version")
            : t("Version {version} is available", { version: newest.version })
      }
    >
      {#if newest && !isNewest}
        {const { url } = $derived(newest)}
        <Button kind="primary" onclick={() => void window.sowuu.openLink(url)}>
          {t("Download")}
        </Button>
      {:else}
        <Button disabled={check.busy} onclick={check.run}>
          {check.busy ? t("Checking…") : t("Check for updates")}
        </Button>
      {/if}
    </Row>
    <Row
      title={t("Log")}
      detail={t("What Sowuu does in the background, for when something goes wrong")}
    >
      <Button onclick={() => void window.sowuu.showLog()}>{t("Show")}</Button>
    </Row>
  </Rows>
</Section>
