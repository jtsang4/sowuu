<!-- What Sowuu cannot settle alone. -->
<script lang="ts">
  import type { Client } from "@sowuu/core/ipc";
  import { refusalsByReason } from "@sowuu/core/messages";
  import { Button, count, Glyph, Row, Rows, Section, t } from "@sowuu/ui";
  import { navigation } from "./navigation.svelte.ts";
  import { textOf } from "./troubles.ts";

  interface Props {
    status: Awaited<ReturnType<Client["status"]>>;
  }
  const { status }: Props = $props();
  const { conflicts, needs, problems, root } = $derived(status);
  const rejected = $derived(refusalsByReason(status.spaces));
</script>

{#if conflicts.length + needs.length + problems.length + rejected.size > 0}
  <Section title={t("Needs attention")}>
    <Rows>
      {#each conflicts as item (item.uri)}
        <Row title={item.title} detail={t("Two versions")}>
          {#snippet icon()}<Glyph kind={item.type} />{/snippet}
          <Button onclick={() => navigation.open(item.uri)}>{t("Compare")}</Button>
        </Row>
      {/each}
      {#each needs as { subject, id, title, device, ...trouble } (`${subject} ${id} ${device}`)}
        <Row
          title={t(title)}
          detail={
            device === null
              ? textOf(trouble)
              : t("On {device}: {text}", { device, text: textOf(trouble) })
          }
        >
          {#if subject !== "device"}
            <Button
              onclick={() =>
                navigation.go({
                  name: "settings",
                  section: subject === "subscription" ? "sources" : "extensions",
                })
              }
            >
              {t("Show")}
            </Button>
          {/if}
        </Row>
      {/each}
      {#each rejected as [message, n] (message)}
        <Row
          title={
            n === 1
              ? t("Refused changes to 1 resource")
              : t("Refused changes to {n} resources", { n: count(n) })
          }
          detail={t(message)}
        />
      {/each}
      {#each problems as problem (problem.path)}
        <Row title={problem.path} detail={t(problem.message)}>
          <Button onclick={() => void window.sowuu.openPath(`${root}/${problem.path}`)}>
            {t("Show")}
          </Button>
        </Row>
      {/each}
    </Rows>
  </Section>
{/if}
