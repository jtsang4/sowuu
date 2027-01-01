<script lang="ts">
  import type { ExtensionInfo } from "@sowuu/core/extensions/manager";
  import type { Client } from "@sowuu/core/ipc";
  import { Button, fileSize, Glyph, Row, Rows, Section, Switch, t } from "@sowuu/ui";
  import Agents from "./Agents.svelte";
  import Configure from "./Configure.svelte";
  import { call, live, Task } from "./core.svelte.ts";
  import { kindNames } from "./kinds.svelte.ts";

  const status = live("status");
  const groups = live("groups");
  const extensions = live("listExtensions");
  const sources = live("sources");
  const nameOf = kindNames();
  let configuring = $state.raw<ExtensionInfo | null>(null);
  /** Per-device helper extensions without sources or owned places (such as background agent setup). */
  const deviceHelpers = $derived(
    (extensions.data ?? []).filter((ext) => {
      const fields = Object.values(ext.settings.fields);
      return (
        ext.state !== "disabled" &&
        ext.owns.length === 0 &&
        fields.length > 0 &&
        fields.every((f) => f.perDevice) &&
        !(sources.data ?? []).some((s) => s.extension === ext.id)
      );
    }),
  );
  const configure = new Task((change: Parameters<Client["configure"]>[0]) =>
    call("configure", change),
  );
  const policy = $derived(status.data?.policy ?? {});
  const mode = $derived(policy.mirror ? "mirror" : status.data?.receiveOnly ? "receive" : "full");
  const excluded = $derived(policy.exclude ?? []);
  const kinds = $derived(
    [
      ...new Set([...(groups.data ?? []).map((g) => g.path.split("/")[1] as string), ...excluded]),
    ].sort(),
  );
  const MODES = [
    ["full", t("Send and receive"), t("The usual choice")],
    [
      "receive",
      t("Receive only"),
      t("Edits stay here. Only pause, resume and confirmations are sent."),
    ],
    [
      "mirror",
      t("Mirror"),
      t("Edits are undone and kept aside. Only pause, resume and confirmations are sent."),
    ],
  ] as const;
  /** Asked once, because it looks at every file. */
  const storage = call("storage");
</script>

{#if status.data}
  {const { root, device } = $derived(status.data)}
  <Section title={t("This device")}>
    <Rows>
      <Row title={t("Name")} detail={t("Your other devices show it too")}>
        <input
          class="field max-w-56"
          aria-label={t("Name of this device")}
          value={device.name}
          onkeydown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
          onchange={async (event) => {
            const input = event.currentTarget;
            const name = input.value.trim();
            if (name) await configure.run({ name });
            input.value = status.data?.device.name ?? name;
          }}
        />
      </Row>
      <Row title={t("Context directory")}>
        {#snippet detail()}<span class="font-mono select-text">{root}</span>{/snippet}
        <Button onclick={() => void window.sowuu.openPath(root)}>{t("Show")}</Button>
      </Row>
    </Rows>
  </Section>
  <Agents />
  {#if deviceHelpers.length > 0}
    <div class="mt-4">
      <Rows>
        {#each deviceHelpers as ext (ext.id)}
          <Row title={t(ext.title)} detail={t(ext.description)}>
            <Button onclick={() => (configuring = ext)}>{t("Settings")}</Button>
          </Row>
        {/each}
      </Rows>
    </div>
  {/if}
  <Section title={t("Sync mode")}>
    {#each MODES as [id, label, hint] (id)}
      <label class="flex items-start gap-3 py-1.5">
        <input
          type="radio"
          name="mode"
          checked={mode === id}
          class="mt-[3px] accent-accent-fill"
          onchange={() =>
            configure.run({
              policy: { ...policy, mirror: id === "mirror" },
              receiveOnly: id !== "full",
            })
          }
        />
        <span>
          <span class="block font-medium">{label}</span>
          <span class="block text-small text-muted">{hint}</span>
        </span>
      </label>
    {/each}
  </Section>
  {#if kinds.length > 0}
    <Section
      title={t("Keep on this device")}
      hint={t("What you turn off is removed only from this disk. It stays on your other devices.")}
    >
      <Rows>
        {#each kinds as kind (kind)}
          <Row title={nameOf(kind)}>
            {#snippet icon()}<Glyph {kind} />{/snippet}
            <Switch
              checked={!excluded.includes(kind)}
              label={nameOf(kind)}
              onchange={(on) => {
                const rest = excluded.filter((x) => x !== kind);
                void configure.run({
                  policy: { ...policy, exclude: on ? rest : [...rest, kind] },
                });
              }}
            />
          </Row>
        {/each}
      </Rows>
    </Section>
  {/if}
  <Section title={t("Large attachments")} hint={t("Larger files are listed but not downloaded.")}>
    <div class="w-52">
      <select
        class="field"
        value={String(policy.maxFileSize ?? "")}
        aria-label={t("Large attachments")}
        onchange={(event) =>
          configure.run({
            policy: { ...policy, maxFileSize: Number(event.currentTarget.value) || undefined },
          })
        }
      >
        <option value="">{t("Download everything")}</option>
        {#each [10, 50, 200, 1000] as size (size)}
          <option value={String(size * 1_000_000)}>{t("Up to {n} MB", { n: size })}</option>
        {/each}
      </select>
    </div>
  </Section>
  {#snippet size(title: string, bytes: number)}
    <Row {title}><span class="data text-muted">{fileSize(bytes)}</span></Row>
  {/snippet}
  {#await storage then { files, history, database, servers }}
    <Section title={t("Storage")}>
      <Rows>
        {@render size(t("Context directory"), files)}
        {@render size(t("Versions"), history)}
        {@render size(t("Search index and records"), database)}
        {#each servers as { server, usage } (server)}
          {#if usage}
            {@render size(server, usage.used + usage.leaving)}
          {/if}
        {/each}
      </Rows>
    </Section>
  {/await}
{/if}
{#if configuring}
  <Configure extension={configuring} onclose={() => (configuring = null)} />
{/if}
