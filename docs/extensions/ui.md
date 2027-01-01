# Pages, viewers, styling, and translations

A page adds a sidebar entry (shown once the extension's `owns` has content, or earlier via ⌘K and Settings). A viewer replaces the body of one type; declare `fields` and `actions` handled by the viewer so the app omits duplicates, and optionally `source: { id, when?, device? }` so the app offers turning on a source with one click. The viewer receives `sourceRuns`: `true` while that source is on where needed, `false` if nobody would run it, or `undefined` until known. It also receives `onOverview` (`true` in a card of the Overview, where a viewer may fold what its own page shows in full, but nothing that the person agrees to) and, when `source.device` names another computer, `sourceDevice` (its display name, absent on that computer itself). Offer the action button only while `sourceRuns` is `true` (while `inProgress.source.when` does not match yet, the app shows its offer below the viewer only if something is missing).

```ts bookmarks/ui.ts
import { defineUi } from "@sowuu/sdk/ui";
import { addTranslations, fromSvelte } from "@sowuu/ui";
import ReadingList from "./ReadingList.svelte";
import { bookmark } from "./viewer.ts";
import zh from "./zh.json" with { type: "json" };

addTranslations({ zh });

export default defineUi((ctx) => {
  ctx.page({ id: "reading-list", title: "Reading list", mount: fromSvelte(ReadingList) });
  ctx.viewer({ type: "bookmark", mount: bookmark });
});
```

## `UiHost`

| Method                              | Effect                                                                               |
| ----------------------------------- | ------------------------------------------------------------------------------------ |
| `list(prefix, { includeGone? })`    | Up to 5000 items below `prefix`. Omits `gone: true` items unless `includeGone: true` |
| `read(uri)` / `readFile(res, path)` | Full resource or one file's text, or `null`                                          |
| `act(target, action, input)`        | Run an action (`target` is a type for `create`)                                      |
| `remove(uri)`                       | Delete with undo toast                                                               |
| `onChange(prefix, callback)`        | Subscribe to updates; returns unsubscribe function                                   |
| `open(uri)` / `toast(text, kind?)`  | Open a resource / show an `"info"` or `"error"` toast                                |
| `settings.get(name)`                | Read an extension setting                                                            |

The app renders the page `title` above your component. Pages cannot call the collector or make network requests; pull data in a source and display resources here.

## With Svelte 5

Sowuu compiles Svelte 5 (runes) with its own Svelte and `@sowuu/ui` (`Button`, `Dialog`, `FieldsForm`, `Markdown`, `Menu`, `Tabs`; see [design-system.md](../design-system.md)):

```svelte bookmarks/ReadingList.svelte
<script lang="ts">
  import type { ResourceSummary } from "@sowuu/sdk";
  import type { UiHost } from "@sowuu/sdk/ui";
  import { Button, t } from "@sowuu/ui";

  const { host }: { host: UiHost } = $props();
  let bookmarks = $state.raw<ResourceSummary[]>([]);
  const open = $derived(bookmarks.filter((b) => b.meta.status === "open"));

  async function load() {
    bookmarks = await host.list("bookmark");
  }
  $effect(() => {
    void load();
    return host.onChange("bookmark", () => void load());
  });

  async function finish(uri: string) {
    try {
      await host.act(uri, "finish");
    } catch (error) {
      host.toast((error as Error).message, "error");
    }
  }
</script>

{#each open as bookmark (bookmark.uri)}
  <p>
    <a href={bookmark.uri}>{bookmark.title}</a>
    <Button onclick={() => finish(bookmark.uri)}>{t("Mark as read")}</Button>
  </p>
{:else}
  <p class="empty">{t("Nothing to read")}</p>
{/each}

<style>
  p {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 8px 0;
    border-bottom: 1px solid var(--line);
  }
  .empty {
    color: var(--muted);
  }
</style>
```

## Without Svelte

`mount(target, props)` returns `{ update?(props), destroy() }`. Without `update`, Sowuu destroys and remounts on prop changes:

```ts bookmarks/viewer.ts
import type { Mount, ViewerProps } from "@sowuu/sdk/ui";

export const bookmark: Mount<ViewerProps> = (target, props) => {
  const link = document.createElement("a");
  link.style.color = "var(--accent)";
  const comments = document.createElement("p");
  comments.style.whiteSpace = "pre-wrap";
  target.append(link, comments);

  const update = ({ resource }: ViewerProps) => {
    link.href = link.textContent = String(resource.meta.url);
    comments.textContent = resource.body;
  };
  update(props);
  return { update, destroy: () => target.replaceChildren() };
};
```

Links to `sowuu://` open inside the app; web links open in the browser. Always use `textContent` for untrusted text.

## Styling and translations

Use CSS custom properties from [design-system.md](../design-system.md) (`var(--ink)`, `var(--muted)`, `var(--line)`, `var(--accent)`) so light and dark themes work. Svelte `<style>` blocks are scoped; without Svelte, use inline `style` or uniquely prefixed `<style>` classes (no `.css` imports, no Tailwind).

English strings are translation keys. Put `"translations": { "zh": "zh.json" }` in the manifest for app-rendered labels, and call `addTranslations({ zh })` + `t("Key", { n })` inside UI code (`locale` from `@sowuu/ui` or `document.documentElement.lang` for formatting):

```json bookmarks/zh.json
{
  "Bookmark": "书签",
  "Bookmarks": "书签",
  "Mark as read": "标为已读",
  "Nothing to read": "没有要读的内容",
  "Reading list": "阅读列表"
}
```
