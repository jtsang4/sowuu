<!-- What the agents of the user know about them from their first answer on, on each device. -->
<script lang="ts">
  import { Button, count, Row, Rows, Section, Switch, t } from "@sowuu/ui";
  import CopyBox from "./CopyBox.svelte";
  import { call, live, Task } from "./core.svelte.ts";
  import LetKnow from "./LetKnow.svelte";
  import { navigation } from "./navigation.svelte.ts";

  const known = live("agents");
  let choosing = $state(false);
  const here = $derived(known.data?.devices.find((device) => device.here));
  const others = $derived(known.data?.devices.filter((device) => !device.here) ?? []);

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
      ? t("It is in the Git repository {repository}. Do not publish it with the page", {
          repository,
        })
      : null;
  };
  const sayOf = ({ on, state, agents }: Device) => {
    const names = agents.map(({ title }) => title).join(t(", "));
    if (on && state === "unknown") {
      return t("Agreed. It has not answered yet, or its Sowuu is too old");
    }
    if (on && state === "older") return t("Agreed. It gets the page when it is connected again");
    if (agents.length > 0) {
      return on
        ? t("{agents} know you", { agents: names })
        : t("{agents} know you until it is connected again", { agents: names });
    }
    return on ? t("There is no agent that Sowuu knows") : t("Its agents do not know you");
  };
</script>

{#if known.data && here}
  {const { note, everywhere } = $derived(known.data)}
  <Section
    title={t("Your agents")}
    hint={t(
      "Choose one page about you, and each of your agents knows it from its first answer on. Correct one of them, and the others know it too.",
    )}
  >
    <Rows>
      {#if note}
        <Row
          title={note.title}
          detail={
            note.deleted
              ? t("This page is deleted")
              : t("{n} characters, in every session", { n: count(note.characters) })
          }
          error={
            note.long
              ? t("That is a lot for every question. Shorten it, or ask an agent to do it")
              : null
          }
        >
          <Button kind="ghost" onclick={() => (choosing = true)}>{t("Change…")}</Button>
          {#if !note.deleted}
            <Button onclick={() => navigation.open(note.uri)}>{t("Show")}</Button>
          {/if}
        </Row>
        <Row title={t("On this device")} detail={t("Also agents that you install later")}>
          <Switch
            label={t("On this device")}
            checked={here.on}
            onchange={(on) => void (on ? add.run(false) : remove.run("here"))}
          />
        </Row>
        {#if others.length > 0 || everywhere}
          <Row title={t("On all my devices")} detail={t("Also devices that you add later")}>
            <Switch
              label={t("On all my devices")}
              checked={everywhere}
              onchange={(on) => void (on ? add.run(true) : remove.run("elsewhere"))}
            />
          </Row>
        {/if}
      {:else}
        <Row
          title={t("Your agents do not know you yet")}
          detail={t("Each one starts from nothing, and hears the same corrections again")}
        >
          <Button kind="primary" onclick={() => (choosing = true)}>
            {t("Let them know you…")}
          </Button>
        </Row>
      {/if}
    </Rows>
    {#if note && (here.on || here.agents.length > 0 || others.length > 0)}
      <div class="mt-3">
        <Rows>
          {#if here.on || here.agents.length > 0}
            {#each here.agents as agent (agent.id)}
              <Row title={agent.title} error={troubleOf(agent)}>
                {#snippet detail()}
                  <span class="font-mono select-text">{placeOf(agent)}</span>
                {/snippet}
                {#if agent.state === "ready"}<span class="text-muted">{t("knows you")}</span>{/if}
              </Row>
            {:else}
              <Row title={t("There is no agent that Sowuu knows")} />
            {/each}
          {/if}
          {#each others as device (device.id)}
            <Row title={device.name ?? device.id} detail={sayOf(device)} />
          {/each}
        </Rows>
      </div>
    {/if}
    <p class="mt-5 mb-2 max-w-lg text-muted">
      {t("For the details, such as the rules for tasks, also run this once in a terminal:")}
    </p>
    <CopyBox text="npx skills add jtsang4/sowuu" />
  </Section>
  {#if choosing}
    <LetKnow
      uri={note && !note.deleted ? note.uri : null}
      several={others.length > 0}
      {everywhere}
      onclose={() => (choosing = false)}
    />
  {/if}
{/if}
