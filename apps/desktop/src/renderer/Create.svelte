<!-- The selected collection supplies its form when it has one. -->
<script lang="ts">
  import { Plus } from "@lucide/svelte";
  import type { Fields, Values } from "@sowuu/sdk";
  import { Dialog, FieldsForm, IconButton, t } from "@sowuu/ui";
  import { call, live, Task } from "./core.svelte.ts";

  const { prefix, onopen }: { prefix: string; onopen: (uri: string) => void } = $props();

  const NOTE: Fields = {
    title: { type: "string", label: "Title", required: true },
    description: { type: "text", label: "Text" },
  };
  const types = live("types");
  const status = live("status");
  const folder = $derived(prefix || "personal/note");
  const kind = $derived(folder.split("/").slice(1).join("/"));
  const type = $derived(types.data?.find((x) => x.id === kind && x.create));
  const label = $derived(
    type || kind === "note"
      ? t("New {type}", { type: t(type?.title ?? "Note") })
      : t("New in {folder}", { folder: kind }),
  );
  let creating = $state(false);

  const send = async (input: Values) => {
    const name = typeof input.title === "string" ? input.title : undefined;
    const { uri } = type
      ? await call("act", { target: folder, action: "create", input, actor: "desktop", name })
      : await call("createIndex", {
          path: folder,
          name,
          text: `# ${name}\n\n${input.description ?? ""}\n`,
        });
    creating = false;
    onopen(uri);
  };
  const create = new Task(send, { inForm: true });
</script>

{#if types.data && status.data && !status.data.policy.mirror}
  <IconButton
    {label}
    onclick={() => {
      create.error = null;
      creating = true;
    }}
  >
    <Plus size={16} strokeWidth={1.6} />
  </IconButton>
{/if}
{#if creating}
  <Dialog title={label} onclose={() => (creating = false)}>
    <FieldsForm
      fields={type?.create?.input ?? NOTE}
      submit={t("Create")}
      busy={create.busy}
      error={create.error}
      onsubmit={create.run}
    />
  </Dialog>
{/if}
