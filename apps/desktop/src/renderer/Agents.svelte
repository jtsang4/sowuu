<!-- What the agents of the user know about them from their first answer on, on each device. -->
<script lang="ts">
  import { Button, count, Row, Rows, Section, Switch, t } from "@sowuu/ui";
  import CopyBox from "./CopyBox.svelte";
  import { call, live, Task } from "./core.svelte.ts";
  import LetKnow from "./LetKnow.svelte";
  import { navigation } from "./navigation.svelte.ts";

  const known = live("agents");
  let choosing = $state(false);
  let touched = $state(false);
  const here = $derived(known.data?.devices.find((device) => device.here));
  const others = $derived(known.data?.devices.filter((device) => !device.here) ?? []);
  const anyOn = $derived(
    Boolean(here?.on || others.some((device) => device.on) || known.data?.everywhere),
  );
  const showSwitches = $derived(Boolean(known.data?.page || anyOn || touched));

  type Device = NonNullable<typeof here>;
  type Agent = Device["agents"][number];

  const add = new Task((everywhere: boolean) => call("addAgents", { everywhere }));
  const remove = new Task((where: "here" | "elsewhere") => call("removeAgents", { where }));

  const placeOf = ({ file, target }: Agent) =>
    target ? t("{file}, a link to {target}", { file, target }) : file;
  const troubleOf = ({ state, message, repository }: Agent) => {
    if (state === "failed") return t(message ?? "The file cannot be written");
    if (state === "cut")
      return t("The file is so long that the agent stops reading before the end");
    return repository
      ? t("This file is in {repository}. A Git commit could include your page.", {
          repository,
        })
      : null;
  };
  const sayOf = ({ on, state, agents }: Device, hasPage: boolean) => {
    const names = agents.map(({ title }) => title).join(t(", "));
    if (on && state === "unknown") {
      return t("Waiting for this device to sync or update Sowuu");
    }
    if (on && state === "older") return t("Waiting for this device to sync");
    const trouble = agents.map(troubleOf).find(Boolean);
    if (trouble) return trouble;
    if (agents.length > 0) {
      return on
        ? hasPage
          ? t("{agents} · Page added", { agents: names })
          : t("{agents} · Instructions added", { agents: names })
        : t("{agents} · Removal pending sync", { agents: names });
    }
    return on
      ? t("No supported agents found")
      : hasPage
        ? t("Page off on this device")
        : t("Off on this device");
  };
</script>

{#if known.data && here}
  {const { page, everywhere } = $derived(known.data)}
  <Section
    title={t("Your agents")}
    hint={t("Choose one page about you. Your agents read it at the start of each conversation.")}
  >
    <Rows>
      {#if page}
        <Row
          title={page.title}
          detail={
            page.deleted
              ? t("This page is deleted")
              : page.byAgent
                ? t("Written down by agents · {n} characters, in every conversation", {
                    n: count(page.characters),
                  })
                : page.characters === 1
                  ? t("1 character, in every conversation")
                  : t("{n} characters, in every conversation", { n: count(page.characters) })
          }
          error={
            page.long
              ? t("That is a lot for every question. Shorten it, or ask an agent to do it")
              : null
          }
        >
          <Button kind="ghost" onclick={() => (choosing = true)}>{t("Change…")}</Button>
          {#if !page.deleted}
            <Button onclick={() => navigation.open(page.uri)}>{t("Show")}</Button>
          {/if}
        </Row>
      {:else}
        <Row
          title={t("No page selected")}
          detail={
            anyOn
              ? t("Sowuu instructions only; choose a page you wrote or start a new one")
              : t("Use a page you wrote or start a new one")
          }
        >
          <Button kind="primary" onclick={() => (choosing = true)}>
            {t("Choose a page…")}
          </Button>
        </Row>
      {/if}
      {#if showSwitches}
        <Row title={t("On this device")} detail={t("Also agents that you install later")}>
          <Switch
            label={t("On this device")}
            checked={here.on}
            onchange={(on) => {
              touched = true;
              void (on ? add.run(false) : remove.run("here"));
            }}
          />
        </Row>
        {#if others.length > 0 || everywhere}
          <Row title={t("On all my devices")} detail={t("Also devices that you add later")}>
            <Switch
              label={t("On all my devices")}
              checked={everywhere}
              onchange={(on) => {
                touched = true;
                void (on ? add.run(true) : remove.run("elsewhere"));
              }}
            />
          </Row>
        {/if}
      {/if}
    </Rows>
    {#if showSwitches && (here.on || here.agents.length > 0 || others.length > 0)}
      <div class="mt-3">
        <Rows>
          {#if here.on || here.agents.length > 0}
            {#each here.agents as agent (agent.id)}
              <Row title={agent.title} error={troubleOf(agent)}>
                {#snippet detail()}
                  <span class="font-mono select-text">{placeOf(agent)}</span>
                {/snippet}
                {#if agent.state === "ready"}
                  <span class="text-muted">{t("Ready for the next conversation")}</span>
                {/if}
              </Row>
            {:else}
              <Row title={t("No supported agents found")} />
            {/each}
          {/if}
          {#each others as device (device.id)}
            <Row title={device.name ?? device.id} detail={sayOf(device, Boolean(page))} />
          {/each}
        </Rows>
      </div>
    {/if}
    <p class="mt-5 mb-2 max-w-lg text-muted">
      {t("To give agents the Sowuu skill, run this once in a terminal.")}
    </p>
    <CopyBox text="npx skills add jtsang4/sowuu" />
  </Section>
  {#if choosing}
    <LetKnow
      uri={page && !page.deleted ? page.uri : null}
      several={others.length > 0}
      {everywhere}
      onclose={() => (choosing = false)}
    />
  {/if}
{/if}
