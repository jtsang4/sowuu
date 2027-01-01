<!-- Chooses or writes the page about the user, and shows word for word what agents get. -->
<script lang="ts">
  import { Button, Dialog, Labeled, Problem, t } from "@sowuu/ui";
  import { call, live, Task } from "./core.svelte.ts";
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
  /** What the user writes. Sources bring in thousands that nobody would choose. */
  const pages = (async () => {
    const groups = await call("groups");
    const own = groups.filter(({ count, collected }) => count > collected);
    const lists = await Promise.all(
      own.map(({ path }) => call("list", { prefix: path, limit: 1000 })),
    );
    return Map.groupBy(lists.flat(), ({ type }) => type);
  })();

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
  // The last answer stays while the next one is on its way, so nothing jumps while somebody types.
  const preview = live("previewAgents", () =>
    page !== NEW ? { uri: page } : own ? { uri: own, text } : null,
  );
  const agree = new Task(
    async () => {
      const chosen = page === NEW ? own : page;
      if (!chosen) return;
      if (page === NEW) {
        await call("write", { uri: chosen, files: { "index.md": text }, actor: "desktop" });
      }
      await call("addAgents", { uri: chosen, everywhere: all });
      onclose();
    },
    { inForm: true },
  );
</script>

<Dialog title={t("Let your agents know you")} wide {onclose}>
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
          <option value={NEW}>{t("Write a new one")}</option>
          {#each groups as [type, list] (type)}
            <optgroup label={nameOf(type)}>
              {#each list as item (item.uri)}
                <option value={item.uri}>{item.title}</option>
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
    {#if preview.data}
      {const { text: given, agents } = $derived(preview.data)}
      <div>
        <p>
          {agents.length > 0
            ? t("It becomes a part of these files. The rest of them stays as it is.")
            : t("There is no agent on this device yet. The ones that you install later get it.")}
        </p>
        <ul class="mt-1.5">
          {#each agents as { title, file, target, repository } (title)}
            <li class="text-muted">
              {title} <span class="font-mono text-small select-text">{target ?? file}</span>
              {#if repository}
                <span class="block text-small text-warn">
                  {t("It is in the Git repository {repository}. Do not publish it with the page", {
                    repository,
                  })}
                </span>
              {/if}
            </li>
          {/each}
        </ul>
      </div>
      <details>
        <summary class="cursor-default text-accent">{t("What they get, word for word")}</summary>
        <pre
          class="mt-2 max-h-72 overflow-y-auto rounded-[9px] bg-sunken p-3 font-mono text-small whitespace-pre-wrap select-text"
          >{given}</pre>
      </details>
    {/if}
    {#if several}
      <label class="flex items-center gap-2.5">
        <input type="checkbox" class="accent-accent-fill" bind:checked={all} />
        {t("On all my devices, also those that I add later")}
      </label>
    {/if}
    <Problem text={agree.error} />
    <div class="flex justify-end">
      <Button kind="primary" type="submit" disabled={agree.busy}>{t("Let them know you")}</Button>
    </div>
  </form>
</Dialog>
