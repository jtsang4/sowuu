<!--
  Overview card body for an offer to keep links named in more than one conversation.
  The Overview Card renders the title and the action buttons ("Keep these" / "No, do not ask for this service").
-->
<script lang="ts">
  import type { ViewerProps } from "@sowuu/sdk/ui";
  import { t } from "@sowuu/ui";

  const { resource }: ViewerProps = $props();
  const meta = $derived(resource.meta);
  const service = $derived(typeof meta.service === "string" ? meta.service : "");
  const serviceName = $derived(typeof meta.serviceTitle === "string" ? meta.serviceTitle : service);
  const program = $derived(typeof meta.program === "string" ? meta.program : "");
  const device = $derived(typeof meta.device === "string" ? meta.device : "");
  const status = $derived(typeof meta.status === "string" ? meta.status : "open");
  const urls = $derived(
    Array.isArray(meta.urls) ? meta.urls.filter((v): v is string => typeof v === "string") : [],
  );
  const counts = $derived(
    Array.isArray(meta.counts) ? meta.counts.map((v) => (typeof v === "number" ? v : 2)) : [],
  );
</script>

<div class="offer">
  {#if status === "declined"}
    <p class="muted">
      {t("You chose not to be asked about {service} again.", { service: serviceName })}
    </p>
  {:else}
    <p class="lead-line">
      {#if program}
        {t(
          "You named these {service} links in more than one conversation. Approving once lets {program} save readable copies and check future {service} links on {device} while they are in use.",
          { service: serviceName, program, device },
        )}
      {:else}
        {t(
          "You named these web pages in more than one conversation. Save readable copies and check them while they are in use.",
        )}
      {/if}
    </p>
  {/if}

  {#if urls.length > 0}
    <ul class="links">
      {#each urls as link, i (link)}
        <li class="link-row">
          <span class="link-url">{link}</span>
          <span class="link-count">
            {t("Named in {n} conversations", { n: counts[i] ?? 2 })}
          </span>
        </li>
      {/each}
    </ul>
  {/if}
</div>

<style>
  .offer {
    display: grid;
    gap: 12px;
  }
  .lead-line {
    color: var(--ink);
    line-height: 20px;
  }
  .muted {
    color: var(--muted);
  }
  .links {
    display: grid;
    gap: 6px;
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .link-row {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
    padding: 8px 10px;
    border-radius: 7px;
    background: var(--sunken);
  }
  .link-url {
    font-family: var(--mono);
    font-size: 12px;
    line-height: 17px;
    color: var(--ink);
    overflow-wrap: anywhere;
  }
  .link-count {
    font-size: 12px;
    line-height: 17px;
    color: var(--muted);
    white-space: nowrap;
  }
</style>
