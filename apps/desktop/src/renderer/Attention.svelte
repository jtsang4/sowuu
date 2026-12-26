<!-- What Sowuu cannot settle alone. -->
<script lang="ts">
  import type { Client } from "@sowuu/core/ipc";
  import { Button, Glyph, Row, Rows, Section, t } from "@sowuu/ui";
  import { navigation } from "./navigation.svelte.ts";

  interface Props {
    status: Awaited<ReturnType<Client["status"]>>;
  }
  const { status }: Props = $props();
  const { conflicts, problems, root } = $derived(status);
</script>

{#if conflicts.length + problems.length > 0}
  <Section title={t("Needs attention")}>
    <Rows>
      {#each conflicts as item (item.uri)}
        <Row title={item.title} detail={t("Two versions")}>
          {#snippet icon()}<Glyph kind={item.type} />{/snippet}
          <Button onclick={() => navigation.open(item.uri)}>{t("Compare")}</Button>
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
