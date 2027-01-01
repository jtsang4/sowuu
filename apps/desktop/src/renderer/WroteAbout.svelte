<!-- What the user wrote where they named this page, such as to an agent. Without such words nothing appears. -->
<script lang="ts">
  import type { About, Wrote } from "@sowuu/core/about";
  import { linkPath } from "@sowuu/core/names";
  import { Button, fullDate, Glyph, shortDate, t } from "@sowuu/ui";
  import { beginningOf, isTitleOf, mainOf } from "./about.ts";

  const { wrote, left }: Pick<About, "wrote" | "left"> = $props();

  const FEW = 3;
  const groups = $derived(
    [
      { title: t("What you wrote about this"), by: undefined },
      // Their source does not tell, so it must not look like the words of the user.
      { title: t("Sent in your name, by you or by a program"), by: "unknown" },
    ].map(({ title, by }) => ({ title, places: wrote.filter((place) => place.by === by) })),
  );
  /** The titles of the groups that show everything. */
  let open = $state<string[]>([]);

  const timeOf = ({ passages, updated }: Wrote) =>
    passages[0]?.at ? Date.parse(passages[0].at) : updated;
  const hasMore = (places: Wrote[]) =>
    places.length > FEW ||
    places.some(
      (place) => place.passages.length > 1 || beginningOf(mainOf(place)) !== mainOf(place),
    );
  const textsOf = (place: Wrote, isOpen: boolean) =>
    isOpen ? place.passages.map(({ text }) => text) : [beginningOf(mainOf(place))];
</script>

{#each groups as { title, places } (title)}
  {#if places.length > 0}
    {const isOpen = $derived(open.includes(title))}
    <section class="mt-12">
      <h2 class="mb-1.5 text-small text-faint">{title}</h2>
      <ol class={isOpen ? "space-y-3" : undefined}>
        {#each isOpen ? places : places.slice(0, FEW) as place (place.uri)}
          {const texts = $derived(textsOf(place, isOpen))}
          <!-- A conversation is mostly called like its first message, which then stands for the title. -->
          {const isNamed = $derived(!isTitleOf(place.title, texts[0] ?? ""))}
          <li>
            <a
              href={place.uri}
              class="-mx-2.5 flex items-start gap-2.5 rounded-lg px-2.5 py-1.5 transition-colors duration-120 hover:bg-hover"
            >
              <span class="mt-0.5 text-muted">
                <Glyph kind={linkPath(place.uri)?.split("/")[1] ?? ""} />
              </span>
              <span class="min-w-0 flex-1 wrap-anywhere whitespace-pre-line">
                {isNamed ? place.title : texts[0]}
              </span>
              <span class="data mt-px text-faint" title={fullDate(timeOf(place))}>
                {shortDate(timeOf(place))}
              </span>
            </a>
            {#each isNamed ? texts : texts.slice(1) as text, i (i)}
              <p class="mb-1.5 pl-6.5 wrap-anywhere whitespace-pre-line text-muted select-text">
                {text}
              </p>
            {/each}
          </li>
        {/each}
      </ol>
      {#if isOpen && left}
        <p class="mt-3 text-small text-faint">
          {t("Older ones are only in the conversations themselves.")}
        </p>
      {:else if !isOpen && hasMore(places)}
        <Button kind="ghost" class="-mx-2.5 mt-1" onclick={() => open.push(title)}>
          {t("Show all of it")}
        </Button>
      {/if}
    </section>
  {/if}
{/each}
