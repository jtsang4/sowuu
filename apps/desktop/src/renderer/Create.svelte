<!-- Creates whatever the present list holds, or a plain note. -->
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
  const space = $derived(prefix.split("/")[0] || "personal");
  const type = $derived(types.data?.find((x) => x.id === prefix.split("/")[1] && x.create));
  const label = $derived(t("New {type}", { type: t(type?.title ?? "Note") }));
  let creating = $state(false);

  async function writeNote({ title, description }: Values): Promise<{ uri: string }> {
    const bytes = crypto.getRandomValues(new Uint8Array(6));
    const uri = `sowuu://${space}/note/${Array.from(bytes, (b) => (b % 36).toString(36)).join("")}`;
    const text = `# ${title as string}\n\n${(description as string | undefined) ?? ""}\n`;
    return call("write", { uri, files: { "index.md": text }, actor: "desktop" });
  }
  const send = async (input: Values) => {
    const target = type && `${space}/${type.id}`;
    const { uri } = target
      ? await call("act", { target, action: "create", input, actor: "desktop" })
      : await writeNote(input);
    creating = false;
    onopen(uri);
  };
  const create = new Task(send, { inForm: true });
</script>

<IconButton
  {label}
  onclick={() => {
    create.error = null;
    creating = true;
  }}
>
  <Plus size={16} strokeWidth={1.6} />
</IconButton>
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
