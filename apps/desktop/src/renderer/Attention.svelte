<!-- What Sowuu cannot settle alone. -->
<script lang="ts">
  import type { Client } from "@sowuu/core/ipc";
  import { Button, Glyph, Row, Rows, Section, t } from "@sowuu/ui";
  import { navigation } from "./navigation.svelte.ts";
  import { textOf } from "./troubles.ts";

  interface Props {
    status: Awaited<ReturnType<Client["status"]>>;
  }
  const { status }: Props = $props();
  const { conflicts, needs, problems, root } = $derived(status);
</script>

{#if conflicts.length + needs.length + problems.length > 0}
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
          <Button
            onclick={() =>
              navigation.go({
                name: "settings",
                section: subject === "extension" ? "extensions" : "sources",
              })
            }
          >
            {t("Show")}
          </Button>
        </Row>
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
