# Sources and notifiers

## Paging, cursors, secrets, and deletion

This chat source uses a secret token, pages with a cursor, and reports deleted messages:

```json chat/package.json
{
  "name": "chat",
  "version": "1.0.0",
  "type": "module",
  "sowuu": {
    "title": "Chat",
    "api": 1,
    "collector": "collector.ts",
    "skill": "skill",
    "owns": ["chat"],
    "settings": { "most": { "type": "number", "label": "Results of a search", "default": 20 } },
    "permissions": { "network": ["chat.example.com"], "secrets": ["token", "server"] }
  }
}
```

```ts chat/collector.ts
import { defineCollector, Unavailable } from "@sowuu/sdk";

type Message = { id: string; edited: string; sent: string; author: string; text: string };
type Page = { messages: Message[]; removed: string[]; next: number; more: boolean };

export default defineCollector((ctx) => {
  const found = new Map<string, Message>();

  ctx.source({
    id: "messages",
    title: "Chat messages",
    params: { server: { type: "string", label: "Server", required: true } },
    interval: 300,
    relation: "own",
    writes: "chat/message",

    async changes({ params, cursor, signal }) {
      const token = await ctx.secrets.get("token");
      if (!token) throw new Unavailable("No token. Run `sowuu ext secret chat token`");
      const response = await fetch(
        `${params.server as string}/messages?after=${Number(cursor ?? 0)}`,
        {
          headers: { authorization: `Bearer ${token}` },
          signal,
        },
      );
      if (response.status === 401) {
        throw new Unavailable("The token has expired. Run `sowuu ext secret chat token`");
      }
      if (!response.ok) throw new Error(`The chat server answered ${response.status}`);
      const page = (await response.json()) as Page;
      for (const message of page.messages) found.set(message.id, message);
      return {
        items: page.messages.map(({ id, edited }) => ({ id, version: edited })),
        deleted: page.removed,
        cursor: page.next,
        more: page.more,
      };
    },

    async fetch({ id }) {
      const message = found.get(id);
      if (!message) return null;
      return {
        title: `${message.author}: ${message.text.slice(0, 60)}`,
        meta: { date: message.sent, author: message.author },
        body: message.text,
        files: { "original/message.json": JSON.stringify(message, null, 2) },
      };
    },
  });
});
```

- **Cursor & `more`**: `cursor` is any JSON value saved only after all batch items store (per device). Return `more: true` to fetch the next batch immediately. Changing a parameter clears the cursor unless it sets `keepsCursor: true`.
- **Deleted**: Return confirmed upstream deletions in `deleted` (omitting an item changes nothing). Sowuu keeps them with `gone: true` (`LIST.md`, CLI, `ctx.resources.list()`), adds `# gone at its source` to `index.md`, and omits them from UI `host.list()` by default. User-deleted items do not return unless restored.
- **Params & UI**: `startsAgent: true` marks paid agent runs; `setup` (<= 200 chars) gives a copyable sentence for an agent instead of a form; `hidden: true` hides a parameter from forms; `summary` gives single-line templates with `{param}` placeholders; `selective: true` omits the "last checked" time when runs inspect only a subset; `perSubscription: true` (with `authored: true`) tells settings each run writes under `<writes>/<id>/` so it can offer "Tell me right away" per run; a parameter named `at` is labelled with the running device's name and time zone when several devices exist.
- **Body & `said`**: `body` is Markdown (inline HTML renders stripped; remote images show alt text, so save needed images in `files`). Return `said: [{ text, at?, by? }]` strictly for passages the user wrote verbatim in `body` (`by: "unknown"` when author is uncertain; omit quotes and bot text). Read `stored.said` in `fetch` to preserve earlier user passages.
- **Multi-part items**: Store parts in `files` and vary `version` when any part changes. Set `keepsFiles: true` if upstream prunes old parts; read `stored` in `fetch` to preserve text; check `cleared` to return `null` if only a remnant remains; return `absorbed: [{ id, into }]` in `changes` when separate items merge.
- **Errors & limits**: Throw `Error` (retries with backoff up to 6h) or `new SourceError(message, hint)` for failures only an agent can repair (does not count as waiting for the person; agents see `hint` in `sowuu status` and routines, and after two days without a good check the Overview says what is old; keep secrets out). Return `null` from `fetch` to skip a permanently unreadable item until its version changes. Calls time out after 5 min (up to 4 concurrent `fetch`es); always pass `signal` and do not leave orphan background processes. Use `linkKey(url)` + `ctx.safeId(...)` to normalize web URLs into one ID.

## Secrets and local storage

Store credentials in secrets (never in `params`, which sync and appear in `sowuu auto ls`). Declare names in `permissions.secrets`; set them with `sowuu ext secret <id> <name>` (or `sowuu dev ext secret ...` in trial, `--remove` to delete). Changing a secret reloads the extension. Keep server URLs in secrets too if collector actions or scripts need them (never send a token to a URL read from a resource).

For non-secret device-local state shared between collector and scripts, use `await ctx.localDir()` (or `await localDir()` in scripts). It stays outside the context directory and never syncs; `sowuu dev reset` clears the trial copy.

When a source holds device-local permissions or data beyond its parameters (such as an approved program path, local file, or samples), declare `local: { describe({ params, signal }), forget({ params, signal }) }` on `ctx.source(...)`. Settings → Automatic and `sowuu auto` query `describe` lazily and show its lines with a **Take back** button that runs `forget` (also called automatically when the subscription is removed, even while paused).

## Per-device sources and parameters

Set `perDevice: true` on a source when each device has its own files (e.g. local transcripts), and prefix every ID with `${ctx.device.slug}/`. Sowuu records the `device` field automatically. Add optional `watch({ notify, signal })` to trigger `changes` immediately on file events:

```json transcripts/package.json
{
  "name": "transcripts",
  "version": "1.0.0",
  "type": "module",
  "sowuu": {
    "title": "Transcripts",
    "api": 1,
    "collector": "collector.ts",
    "owns": ["transcript"],
    "permissions": { "files": ["~/Transcripts"] }
  }
}
```

```ts transcripts/collector.ts
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, watch } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { defineCollector } from "@sowuu/sdk";

const directory = join(homedir(), "Transcripts");

export default defineCollector((ctx) => {
  const names = new Map<string, string>();

  ctx.source({
    id: "files",
    title: "Text files in Transcripts",
    interval: 600,
    relation: "own",
    writes: "transcript",
    perDevice: true,

    async changes() {
      if (!existsSync(directory)) return { items: [] };
      const texts = readdirSync(directory).filter((name) => name.endsWith(".txt"));
      return {
        items: texts.map((name) => {
          const key = createHash("sha256").update(name).digest("hex").slice(0, 16);
          const id = `${ctx.device.slug}/${key}`;
          names.set(id, name);
          return { id, version: String(statSync(join(directory, name)).mtimeMs) };
        }),
      };
    },

    async fetch({ id }) {
      const name = names.get(id) as string;
      return { title: name, body: readFileSync(join(directory, name), "utf8") };
    },

    watch({ notify, signal }) {
      if (existsSync(directory)) watch(directory, { signal }, () => notify());
    },
  });
});
```

Mark device-specific paths in `params` with `perDevice: true` so users can configure each device from anywhere (`sowuu auto set <id> directory=/srv/logs --for "Home server"`).

## When a device cannot run, and multiple devices

Throw `new Unavailable(message, hint?, offer?)` when this device lacks a login, program, or valid parameter (shown immediately on all devices; retried on schedule; warning in `dev check`). Passing `offer` (non-`perDevice` params) shows a one-click approval diff in the app. Never throw `Unavailable` at top-level `defineCollector` — register the same sources/processors/actions on every device. Restrict platforms with npm `"os"` / `"cpu"`.

When two devices collect the same source, latest write wins without conflicts: keep content deterministic, include the account in the ID (`ctx.safeId(account)`), and use authored types (not sources) for user-edited content.

## Notifiers

`ctx.notifier({ id, title, params?, readers(params), send({ params, title, text, signal }) })` delivers notifications off-device. Sowuu calls `send` for Overview items with a future `date` and for paths where the person turned on "Tell me right away" (`sowuu auto notify`), whatever extension they come from. Put the full destination in `params` (Sowuu adds `shows` and requires a confirmation code from a real first message via `sowuu auto add <ext>/<notifier>`). Use HTTPS with `redirect: "error"`, send plain text, and throw on failure (Sowuu surfaces HTTP status codes safely).
