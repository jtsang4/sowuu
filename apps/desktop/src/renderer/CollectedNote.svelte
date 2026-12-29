<!-- What the user should know before what sources brought in is deleted. -->
<script lang="ts">
  import type { Collected } from "@sowuu/core/core";
  import { count, fileSize, t } from "@sowuu/ui";

  const { found }: { found: Collected } = $props();
</script>

<p class="text-muted">
  {t("{n} resources, {size}.", { n: count(found.count), size: fileSize(found.bytes) })}
  {found.onlyHere
    ? t("They disappear only on this device, because it sends no changes.")
    : t("They disappear on all devices.")}
  {t("What you wrote yourself stays.")}
</p>
<p class="mt-3 text-muted">
  {t(
    "When the source is collected again, it brings back what it still has. What was deleted there in the meantime is lost, such as old sessions that an agent cleaned up.",
  )}
</p>
{#if found.gone > 0}
  <p class="mt-3 text-warn">
    {t("{n} of them no longer exist at their source, so nothing brings them back.", {
      n: count(found.gone),
    })}
  </p>
{/if}
{#each found.collectedBy as { title, devices } (title)}
  <p class="mt-3 text-warn">
    {t(
      "{title} is still collected by {devices}, so it returns at once. Pause or remove it first.",
      {
        title: t(title),
        devices: devices.join(", "),
      },
    )}
  </p>
{/each}
