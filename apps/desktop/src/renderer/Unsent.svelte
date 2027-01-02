<!-- What somebody had written on a card that is gone. -->
<script lang="ts">
  import { Button, t } from "@sowuu/ui";
  import { keepDraft } from "./drafts.ts";
  import { unsent } from "./turn.svelte.ts";

  function discard() {
    keepDraft(`${unsent.uri}#sentence`, null);
    unsent.text = "";
  }
</script>

<section role="status" class="mt-7 rounded-xl bg-raised px-5 py-4 shadow-raised">
  <p class="text-muted">
    {t("“{title}” waits for no answer any more. You had written this, and it was not sent:", {
      title: unsent.title,
    })}
  </p>
  <p class="my-2 select-text whitespace-pre-wrap wrap-anywhere">{unsent.text}</p>
  <Button onclick={() => navigator.clipboard.writeText(unsent.text)}>{t("Copy")}</Button>
  <Button kind="ghost" onclick={discard}>{t("Discard")}</Button>
</section>
