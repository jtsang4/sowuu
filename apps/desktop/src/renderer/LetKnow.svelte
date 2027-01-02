<!-- Chooses or writes the page about the user, and shows word for word what agents get. -->
<script lang="ts">
  import { linkPath } from "@sowuu/core/names";

  import { Button, Dialog, Labeled, Problem, t } from "@sowuu/ui";
  import { call, sayError, Task } from "./core.svelte.ts";
  import { kindNames } from "./kinds.svelte.ts";

  interface Props {
    /** The present page. */
    uri: string | null;
    /** Whether there are other devices. */
    several: boolean;
    everywhere: boolean;
    onclose: () => void;
  }
  const { uri, several, everywhere, onclose }: Props = $props();

  const NEW = "";
  const nameOf = kindNames();
  const pages = call("list", { authored: true, limit: -1 }).then((items) =>
    Map.groupBy(items, ({ type }) => type),
  );

  // svelte-ignore state_referenced_locally
  let page = $state(uri ?? NEW);
  // svelte-ignore state_referenced_locally
  let all = $state(everywhere);
  let text = $state(
    [
      `# ${t("About me")}`,
      `## ${t("Who I am")}`,
      `## ${t("How I want things")}`,
      `## ${t("How I keep my things")}`,
    ].join("\n\n") + "\n\n",
  );
  /** Where a new one goes. */
  let own = $state<string | null>(null);
  void (async () => {
    const simple = "sowuu://personal/note/me";
    own = (await call("read", { uri: simple })) ? `${simple}-${Date.now().toString(36)}` : simple;
  })();
  const preview = $derived(
    page ? call("previewAgents", { uri: page }) : own && call("previewAgents", { uri: own, text }),
  );
  const agree = new Task(
    async () => {
      if (!preview) return;
      const choice = await preview;
      let revision = choice.revision;
      if (page === NEW) {
        const saved = await call("write", {
          uri: choice.uri,
          base: null,
          files: { "index.md": text },
          actor: "desktop",
        });
        revision = saved.revision;
      }
      await call("addAgents", { uri: choice.uri, revision, everywhere: all });
      onclose();
    },
    { inForm: true },
  );
</script>

<Dialog title={t("Choose a page for your agents")} wide {onclose}>
  <form
    class="grid gap-4"
    onsubmit={(event) => {
      event.preventDefault();
      void agree.run();
    }}
  >
    <Labeled label={t("Page about you")}>
      {#await pages then groups}
        <select class="field" bind:value={page}>
          <option value={NEW}>{t("Write a new page")}</option>
          {#each groups as [type, list] (type)}
            <optgroup label={nameOf(type)}>
              {#each list as item (item.uri)}
                <option value={item.uri}>
                  {item.title} · {linkPath(item.uri)?.split("/").at(-1)}
                </option>
              {/each}
            </optgroup>
          {/each}
        </select>
      {/await}
    </Labeled>
    {#if page === NEW}
      <Labeled label={t("Text")}>
        <textarea class="field" rows="11" bind:value={text}></textarea>
      </Labeled>
    {/if}
    {#if preview}
      {#await preview then { text: given, agents }}
        <div>
          <p>
            {agents.length > 0
              ? t("Sowuu adds a copy to these files and keeps it up to date.")
              : t("Supported agents you install later will also get this page.")}
          </p>
          <ul class="mt-1.5">
            {#each agents as { title, file, target, repository } (title)}
              <li class="text-muted">
                {title} <span class="font-mono text-small select-text">{target ?? file}</span>
                {#if repository}
                  <span class="block text-small text-warn">
                    {t("This file is in {repository}. A Git commit could include your page.", {
                      repository,
                    })}
                  </span>
                {/if}
              </li>
            {/each}
          </ul>
        </div>
        <details>
          <summary class="cursor-default text-accent">{t("Preview the instructions")}</summary>
          <pre
            class="mt-2 max-h-72 overflow-y-auto wrap-anywhere rounded-[9px] bg-sunken p-3 font-mono text-small whitespace-pre-wrap select-text"
            >{given}</pre>
        </details>
        {#if several}
          <label class="flex items-center gap-2.5">
            <input type="checkbox" class="accent-accent-fill" bind:checked={all} />
            {t("On all my devices, also those that I add later")}
          </label>
        {/if}
        <Problem text={agree.error} />
        <div class="flex justify-end">
          <Button
            kind="primary"
            type="submit"
            disabled={agree.busy || (page === NEW && !text.trim())}
          >
            {t("Use this page")}
          </Button>
        </div>
      {:catch error}
        <Problem text={sayError((error as Error).message)} />
      {/await}
    {/if}
  </form>
</Dialog>
