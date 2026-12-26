<!-- A button that asks before it does something that cannot be taken back. -->
<script lang="ts">
  import Button from "./Button.svelte";
  import type { ButtonKind } from "./Button.svelte";
  import Dialog from "./Dialog.svelte";
  import { t } from "./i18n.svelte.ts";

  interface Props {
    label: string;
    question: string;
    consequence: string;
    onconfirm: () => void;
    kind?: ButtonKind;
  }
  const { label, question, consequence, onconfirm, kind }: Props = $props();
  let asking = $state(false);
</script>

<Button {kind} onclick={() => (asking = true)}>{label}</Button>
{#if asking}
  <Dialog title={question} onclose={() => (asking = false)}>
    <p class="mb-5 text-muted">{consequence}</p>
    <div class="flex justify-end gap-2">
      <Button onclick={() => (asking = false)}>{t("Cancel")}</Button>
      <Button
        kind="danger"
        onclick={() => {
          asking = false;
          onconfirm();
        }}
      >
        {label}
      </Button>
    </div>
  </Dialog>
{/if}
