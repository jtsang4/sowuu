<!-- What the user should know before what sources brought in is deleted. -->
<script lang="ts">
  import type { Collected } from "@sowuu/core/core";
  import { count, fileSize, t } from "@sowuu/ui";
  import { nameOf } from "./troubles.ts";

  const { found }: { found: Collected } = $props();
</script>

<p class="text-muted">
  {found.count === 1
    ? t("1 resource, {size}.", { size: fileSize(found.bytes) })
    : t("{n} resources, {size}.", { n: count(found.count), size: fileSize(found.bytes) })}
  {found.onlyHere
    ? t("This content disappears only on this device, because it sends no changes.")
    : t("This content disappears on all devices.")}
  {t("What you wrote yourself stays.")}
</p>
<p class="mt-3 text-muted">
  {t(
    "When the source is collected again, it brings back what it still has. What was deleted there in the meantime is lost, such as old conversations an agent deleted.",
  )}
</p>
{#if found.gone > 0}
  <p class="mt-3 text-warn">
    {found.gone === 1
      ? t("1 resource no longer exists at its source and cannot be brought back.")
      : t("{n} of them no longer exist at their source, so nothing brings them back.", {
          n: count(found.gone),
        })}
  </p>
{/if}
{#each found.collectedBy as { devices, ...source } (nameOf(source))}
  <p class="mt-3 text-warn">
    {t(
      "{title} is still collected by {devices}, so it returns at once. Pause or remove it first.",
      {
        title: nameOf(source),
        devices: devices.join(", "),
      },
    )}
  </p>
{/each}
