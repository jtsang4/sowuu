# Write an extension

An extension is a folder (or npm package) with TypeScript/Svelte source files and a `sowuu` field in `package.json`. No build step, Node.js, or `npm install` is needed: Sowuu compiles TypeScript and Svelte 5 itself and supplies `@sowuu/sdk` and `@sowuu/ui`.

| Part        | Exports                  | What it does                                               | Where it runs                     |
| ----------- | ------------------------ | ---------------------------------------------------------- | --------------------------------- |
| `collector` | `defineCollector(ctx)`   | Sources, processors, extractors, notifiers, device actions | Devices the user chooses          |
| `types`     | `defineTypes(ctx)`       | Content types, Overview rules, pure actions                | Every device (no Node.js modules) |
| `ui`        | `defineUi(ctx)`          | Sidebar pages and resource viewers                         | Every device with the desktop app |
| `skill`     | `SKILL.md` + `scripts/*` | Agent instructions and CLI scripts                         | Wherever an agent or user runs it |

Manifest fields under `"sowuu"` in `package.json`: `title` (required), `description`, `api: 1` (required), `owns` (required array of every type prefix written by sources, types, or processors; or `[]`), `collector`, `types`, `ui`, `skill`, `permissions` (`{ network?, files?, secrets? }`), `settings`, `translations`. Extension ID comes from `name` (`@me/sowuu-crm` → `me-sowuu-crm`).

## Resources and fields

A resource is a folder with `index.md`, addressed as `sowuu://personal/<type>/<id>` (`type` may have slashes, e.g. `chat/message`). Keep IDs stable NFC strings; use `ctx.safeId(text)` for arbitrary keys and `ctx.safeFileName(name)` for files.

Content returned by sources, actions, and processors has `{ title, meta?, body, files? }`:

- `title` and `meta` become YAML frontmatter (`null` omits a field; nested objects stay hidden in the app).
- `body` is Markdown; `files` maps relative paths to `string | Uint8Array` (search indexes them, except `original/`).
- Standard fields: `date` (ISO date `2027-03-05` or zoned timestamp; `new Date()` uses the user's local zone, not UTC), `status` (`open`, `doing`, `done`, `canceled`, `active`, `archived`), `assignee`, `project`, `url` (canonical web URL). Any `sowuu://` URI creates a backlink.
- `localIso(time?)` from `@sowuu/sdk` formats a moment on the user's local clock with milliseconds and offset (e.g. `2027-01-02T03:45:12.345+08:00`) for timestamps written into pages.
- `shortPath(text)` from `@sowuu/sdk` expands short context paths (`note/plan`, `personal/note/plan`) to `personal/...` in scripts that take paths outside `type: "resource"` fields.

## A source (`collector.ts`)

This complete extension ([examples/json-feed](../examples/json-feed)) pulls a JSON feed:

```json json-feed/package.json
{
  "name": "json-feed",
  "version": "1.0.0",
  "type": "module",
  "sowuu": {
    "title": "JSON feeds",
    "description": "Keeps the articles of websites that publish a JSON feed.",
    "api": 1,
    "collector": "collector.ts",
    "owns": ["feed"]
  }
}
```

```ts json-feed/collector.ts
import { createHash } from "node:crypto";
import { defineCollector } from "@sowuu/sdk";

interface Article {
  id: string;
  title?: string;
  url?: string;
  content_text?: string;
  date_published?: string;
}

const hash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

export default defineCollector((ctx) => {
  const found = new Map<string, Article>();

  ctx.source({
    id: "articles",
    title: "JSON feed",
    params: { url: { type: "string", label: "Address of the feed", required: true } },
    interval: 3600,
    relation: "followed",
    writes: "feed",

    async changes({ params, signal }) {
      const response = await fetch(params.url as string, { signal });
      if (!response.ok) throw new Error(`The website answered ${response.status}`);
      const { items } = (await response.json()) as { items: Article[] };
      return {
        items: items.map((article) => {
          const id = hash(`${params.url as string} ${article.id}`);
          found.set(id, article);
          return { id, version: hash(JSON.stringify(article)) };
        }),
      };
    },

    async fetch({ id }) {
      const { title, url, content_text, date_published } = found.get(id) as Article;
      return {
        title: title ?? url ?? id,
        meta: { url: url ?? null, date: date_published ?? null },
        body: content_text ?? "",
      };
    },
  });
});
```

Key source options:

- `changes({ params, cursor, signal, manual })` returns `{ items: [{ id, version }], deleted?: string[], cursor?, more? }`. `params` fields take `{ type, label?, required?, default? }`. `fetch({ id, params, signal, stored, cleared })` runs only when `version` changes (in the same process right after `changes`).
- `deleted` marks disappeared items `gone: true` (`LIST.md`, CLI, `ctx.resources.list()` keep them; UI `host.list()` omits them by default). Re-listing in `items` clears `gone`.
- `relation`: `"own"` (user's own data) or `"followed"` (others'). Set `authored: true` (with `"own"`) for summaries/warnings written directly for the user, and `perSubscription: true` if each run writes under `<writes>/<id>/`.
- Read credentials with `await ctx.secrets.get("name")` (never put secrets in `params`). Throw `new Unavailable(message)` when this device lacks a login or program.
- Keep versions deterministic (no scrape timestamps) so unchanged pulls write nothing.

## Types, Overview, and processors

Register types in `types.ts` (no Node.js imports) to give content labels, sorting dates, actions, or Overview cards:

```ts
import { defineTypes } from "@sowuu/sdk";

export default defineTypes((ctx) => {
  ctx.type({
    id: "alert",
    title: "Alert",
    plural: "Alerts",
    date: { field: "due", overdue: { status: ["open"] } }, // omit unless there is a real future cutoff
    overview: { status: ["open"] }, // or array of clauses; unset fields match only if `null` is listed
    actions: {
      dismiss: {
        title: "Dismiss",
        when: { status: ["open"] },
        run: () => ({ set: { status: "done" }, message: "Dismissed" }),
      },
    },
  });
});
```

Register a processor in `collector.ts` to derive resources (such as alerts) when watched prefixes change — including synced resources written by sources in the same extension (a processor ignores only its own derived output):

```ts
ctx.processor({
  id: "alerts",
  title: "Alerts",
  watches: ["booking"],
  async run({ changed, signal }) {
    // Each item in `changed`: { uri, type, title, meta, updated, deleted?, gone?, conflicted? }
    // `ctx.resources` has: list(prefix) [includes gone], read(uri), search(q), changes({ since?, prefix? })
    return [
      { path: "alert/item-1", title: "Moved booking", meta: { status: "open" }, body: "Details…" },
      // or { path: "alert/old", deleted: true }
    ];
  },
});
```

`path` must start with a prefix in `owns` (without `personal/`), with at least two segments. Keep Overview items short, self-contained, and reserved for items needing attention (`sowuu status` shows them too); never bind `date` on an `overview` type to a past discovery time.

## A page (`ui.ts`)

```ts
import { defineUi } from "@sowuu/sdk/ui";

export default defineUi((ctx) => {
  ctx.page({
    id: "week",
    title: "Coming week",
    mount(target, { host }) {
      const render = async () => {
        const items = await host.list("feed"); // omits gone: true unless { includeGone: true }
        target.textContent = items.map((i) => i.title).join(", ") || "Nothing yet";
      };
      void render();
      const stop = host.onChange("feed", () => void render());
      return { destroy: stop };
    },
  });
});
```

- `host` methods: `list(prefix, { includeGone? })` (up to 5000; omits `gone` by default), `read(uri)`, `readFile(resource, path)`, `act(target, action, input)`, `remove(uri)`, `onChange(prefix, cb)`, `open(uri)`, `toast(text, kind?)`, `settings.get(name)`.
- For Svelte 5 (runes), pass `mount: fromSvelte(MyPage)` from `@sowuu/ui` (`Button`, `Dialog`, `FieldsForm`, `Markdown`, `Menu`, `Tabs`).
- Style with design tokens (`var(--ink)`, `var(--muted)`, `var(--line)`, `var(--accent)`; see `sowuu skills design-system`). No Tailwind classes, no `.css` imports, no network requests or remote images. Use `textContent` (never `innerHTML`) for untrusted text. Links to `sowuu://` open inside the app.

## Try, install, and reload

```sh
sowuu ext new my-ext                      # starter template + .sowuu/ types, docs, examples
cd my-ext                                 # no npm install needed
sowuu dev check                           # checks types/skill and runs sources & processors for real
sowuu dev auto pause                      # stop sources/processors (including in dev check) until dev auto resume
sowuu dev auto add my-ext/source k=v      # add a source in the trial space
sowuu dev auto run                        # pull now in the trial space
sowuu dev ls <type>                       # list trial resources (sowuu dev read <path> to inspect)
sowuu dev press <type-or-path> <action>   # run a type action as the app button does
sowuu dev shot <page> page.png            # render a page to PNG + text (needs the desktop app)
sowuu dev reset                           # clear trial content (secrets stay)
```

- `ctx.log(message)` and `console.log` print to stderr on the next `sowuu dev` command, with source-mapped lines on errors.

Install into the real Sowuu once tested and approved:

```sh
sowuu ext add . --yes                     # install local directory on this device
sowuu ext reload my-ext                   # recompile & restart after edits
sowuu auto add my-ext/source k=v          # start regular pulls (prints <id>)
sowuu auto run <id>                       # run immediately
sowuu ext rm my-ext                       # remove extension and its automatic runs (content stays)
```

## More by topic

Read a topic with `sowuu skills extension-guide/<topic>` or in `.sowuu/docs/extensions/<topic>.md`:

| Topic                                                                                           | Covers                                                                                                                        |
| ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| [`sources`](extensions/sources.md) (`extension-guide/sources`)                                  | Cursors & paging, secrets, `localDir`, per-device sources/params, `watch`, `Unavailable`, `said`, multi-part items, notifiers |
| [`types`](extensions/types.md) (`extension-guide/types`)                                        | `create`, actions (`when`, `exclusive`, `actor`, `edit`/`note`), `filters`/`groupBy`, Overview details, collector actions     |
| [`processors`](extensions/processors.md) (`extension-guide/processors`)                         | Processors, extractors, `ctx.resources.changes`, calling the user's agent (`agent-providers`), settings                       |
| [`ui`](extensions/ui.md) (`extension-guide/ui`)                                                 | Svelte 5 & plain DOM pages/viewers, `fields`/`actions`/`source`/`sourceRuns`, styling, translations                           |
| [`skills-and-publish`](extensions/skills-and-publish.md) (`extension-guide/skills-and-publish`) | `SKILL.md` (with conditional sections), `defineScript` scripts, permissions, CI, publishing, updates, compatibility           |
