# Types, actions, and Overview

## Types only (no collector, no build step)

When the user asks Sowuu to track or show upcoming and late dates on pages they already write, do not edit or move their pages or enable built-in tasks. Write only `package.json` and `types.ts` in a folder outside `~/sowuu` (no collector, no `ext new` template needed) and install it right away — their request is the go-ahead, since `types.ts` has no collector and no Node.js modules. Match the user's own words for `title` and `plural`. For pages that only have a deadline, declare `date` with `overdue` and omit `overview` (otherwise undated pages of that type also wait on Overview). Unset fields like `status` still match `overdue`, so existing pages need no `status` field:

```json order-dates/package.json
{
  "name": "order-dates",
  "version": "1.0.0",
  "type": "module",
  "sowuu": {
    "title": "Order dates",
    "description": "Tracks due dates on order pages.",
    "api": 1,
    "types": "types.ts",
    "owns": ["order"]
  }
}
```

```ts order-dates/types.ts
import { defineTypes } from "@sowuu/sdk";

export default defineTypes((ctx) => {
  ctx.type({
    id: "order",
    title: "Order",
    plural: "Orders",
    date: { field: "due", overdue: { status: ["open"] } },
  });
});
```

Install it directly with `sowuu ext add ./order-dates --yes` (keep the folder in place), then check `sowuu status` and `sowuu ls <type>` to confirm overdue and upcoming dates appear.

## Forms, actions, and shared logic

Types define forms (`create`), buttons (`actions`), sorting/filtering, and Overview rules for synced or authored content. Because `types.ts` runs on every device (even offline), it cannot import Node.js modules (`fetch` and `crypto.randomUUID()` work). Share pure action logic between `types.ts` and agent scripts:

```json bookmarks/package.json
{
  "name": "bookmarks",
  "version": "1.0.0",
  "type": "module",
  "sowuu": {
    "title": "Bookmarks",
    "description": "Pages to read later.",
    "api": 1,
    "collector": "collector.ts",
    "types": "types.ts",
    "ui": "ui.ts",
    "skill": "skill",
    "translations": { "zh": "zh.json" },
    "owns": ["bookmark", "reading-list"]
  }
}
```

```ts bookmarks/changes.ts
import type { Action, Creation } from "@sowuu/sdk";

export const newBookmark = {
  input: {
    url: { type: "string", label: "Address", required: true },
    title: { type: "string", label: "Title" },
    tags: { type: "list", label: "Tags" },
  },
  run: ({ input: { url = "", title, tags = null } }) => ({
    title: (title ?? url) as string,
    meta: { status: "open", url, tags },
    body: "",
  }),
} satisfies Creation;

export const finish = {
  when: { status: ["open"] },
  run: () => ({ set: { status: "done" }, message: "Marked as read" }),
} satisfies Action;

export const comment = {
  input: { text: { type: "text", label: "Comment", required: true } },
  run: ({ resource, input, actor }) => ({
    body: `${resource.body}\n${actor}: ${input.text as string}\n`,
  }),
} satisfies Action;
```

```ts bookmarks/types.ts
import { defineTypes } from "@sowuu/sdk";
import { comment, finish, newBookmark } from "./changes.ts";

export default defineTypes((ctx) => {
  ctx.type({
    id: "bookmark",
    title: "Bookmark",
    plural: "Bookmarks",
    create: newBookmark,
    actions: {
      finish: { title: "Mark as read", ...finish },
      comment: { title: "Add comment", ...comment },
    },
  });
});
```

## Dates, filters, and groups

- **`date`**: `{ field: "start" }` (passes after that date) or `{ field: "due", overdue: { status: ["open", "doing"] } }` (overdue while matching). Without `overdue`, `open: { status: ["open"] }` names which ones the date still matters for; the others count as closed and come last. Affects list ordering, `LIST.md`, `--since`/`--until`, and Overview urgency. Values must be ISO dates (`2027-01-31`) or timestamps (`2027-01-31T18:00`, with zone if global).
- **`filters`**: e.g. `["date", "directory", "model"]` adds filter controls above lists in the app (`sowuu ls --where` works on any field; `--where due=` finds unset values).
- **`groupBy`**: `{ field: "project", plural: "Projects" }` adds a grouped view beside the main list (use device-independent values).

## Overview

`overview` selects resources waiting for the user: `{ status: ["open"] }` or an array of OR clauses. Unset fields never match unless `null` is listed (`{ answer: [null] }`).

- **`inProgress`**: `{ when: { status: ["doing"] }, until: "workingUntil" }` or `source: { id: "deliver", when: { status: ["ready"] }, device: "printer" }` keeps items visible without counting as waiting until `until` passes or the source/device cannot run. When `inProgress.source` is off, paused, failing, or its device has been away for 15 minutes, the resource waits for an agent (or the extension if it has no skill), stands below what needs the person out of the waiting count, and counts again after a day (or at its earlier `date`); `sowuu status` reports it the same way.
- **Cards**: Write self-contained text and outcome-named actions. The first single-`string`/`text` action renders inline. Cards longer than ~20 lines (or with missing pictures) disable actions until expanded. The app passes the displayed revision as `seen` to reject stale clicks.
- **Deadlines**: Earliest `date` comes first. With `date: { field: "pickup" }`, a past date shows as missed and does not wait or remind; with `overdue: { status: ["open"] }`, an open item also appears on the Overview from the day before while open, and reminds unless seen then. Never bind `date` on an `overview` type to a past discovery or occurrence time (`detected`, `received`) — keep that in a plain field and omit `date` unless there is a real future cutoff. Include a time zone offset for a fixed instant. Sowuu reminds ~4 hours before a future `date` (avoiding night), or right away only if the person turns on "Tell me right away" for that path.

## Actions and input fields

- **Input types**: `string`, `text`, `number`, `boolean`, `enum` (`options`), `list`, `resource` (`of: "<type>"`; app picks by title and offers inline creation if that type has `create`).
- **`run({ resource, input, actor })`** returns any subset of `{ set, title, body, files, delete, message }` (`set: { k: null }` removes a field; throw `Error` to refuse). Pure actions may re-run on concurrent edits, so never perform side effects there.
- **`when`**: enables the action only while each listed field has one of its listed values (unset fields do not block).
- **`exclusive: true`**: coordinates simultaneous claims across devices via the sync server (see [todo/src/changes.ts](../../extensions/todo/src/changes.ts)).
- **UI conventions**: First two available actions show as buttons, rest in a menu. An action named `edit` pre-fills title, fields, and `description` (body). Files in `notes/*.md` render as notes alongside an action named `note`.
- **State on synced content**: Upstream updates replace synced resources, so store user decisions in a separate authored type pointing at the synced `uri`, created from a page/viewer via `host.act("mark", "create", { target: uri })`.

## Device-dependent actions (`collector.ts`)

Actions that need local credentials or send external requests belong in `defineCollector` via `ctx.action(type, name, definition)`. They run once on the clicking device (no `exclusive`), can use `ctx.secrets` and throw `Unavailable`, and can share the same helper with an agent script.
