# Processors, extractors, agents, and settings

## Processors

A processor derives resources from other content. Sowuu calls `run` ~2s after changes below `watches`, including synced items written by sources in the same extension:

```ts bookmarks/collector.ts
import { defineCollector } from "@sowuu/sdk";

export default defineCollector((ctx) => {
  ctx.processor({
    id: "reading-list",
    title: "Reading list",
    watches: ["bookmark"],
    async run() {
      const bookmarks = await ctx.resources.list("bookmark");
      const open = bookmarks.filter((b) => b.meta.status === "open");
      return [
        {
          path: "reading-list/open",
          title: `Reading list (${open.length})`,
          body: open.map((b) => `- [${b.title}](${b.uri})`).join("\n"),
        },
      ];
    },
  });
});
```

- **`path`**: must sit inside `owns` without `personal/`, with at least two segments (`reading-list/open`). Return `{ path, deleted: true }` to remove a derived resource.
- **`changed`**: up to 200 changed resources since the last success, with `deleted: true` on removals and `gone: true` when gone upstream. First runs see existing resources; check `updated` if each item costs money.
- **`interval`**: optional seconds to also run periodically (`changed` is `[]`); unchanged output writes no new version.
- **Retries & loops**: Errors retry starting at 30s with the same changes (backing off exponentially up to 1 hour). A processor ignores its own derived output; rapid loops (more than 20 changes to the same resource in 10 minutes) fail with a notice and enter the same backoff.
- **Where it runs**: npm/Git extensions run processors on one chosen device (`sowuu ext process-on`); built-in and local extensions run on each device that has them.

## Reading changes (`ctx.resources.changes`)

`ctx.resources` reads all content: `ctx.resources.list(prefix)`, `ctx.resources.read(uri)`, `ctx.resources.search(query, { limit? })`, and `ctx.resources.changes(request)`. `changes` diffs two states and returns a `mark` to pass next time:

```ts
const { mark } = await ctx.resources.changes({ since: "now" });
const { changes, rest, mark: next } = await ctx.resources.changes({ since: mark, prefix: "note" });
```

- Without `prefix`, source/processor items are summarized in `collected`, and `mark` advances past `rest` (read `rest` requests first). With `prefix`, `mark` stops where the page ends.
- For `shortened` entries, re-query with that answer's `since` and the resource's URI as `prefix`.
- Marks are per-device and valid only for the same or narrower `prefix` (never share one mark across devices without keying by `ctx.device.slug`).

## Extractors

An extractor turns non-text files into searchable text (`sowuu read <file>`), one file at a time, kept locally without modifying the file:

```ts
import { defineCollector } from "@sowuu/sdk";

export default defineCollector((ctx) => {
  ctx.extractor({
    id: "pdf",
    title: "PDF documents",
    extensions: [".pdf"],
    methods: ["text"],
    version: "1",
    async extract({ path, signal }) {
      const text = await readPdf(path, signal);
      return text
        ? { status: "ok", pages: [{ page: 1, method: "text", text }] }
        : { status: "empty" };
    },
  });
});
```

- `extensions` are lowercase file endings (yours overrides a built-in extractor for the same ending). `path` is a safe-named temporary copy; `name` is the original name.
- `methods` lists what this device can do: `"text"` (embedded text) and/or `"recognised"` (OCR/transcription, marked by Sowuu; default `["text"]`). Return `[]` if a required program is missing so Sowuu skips this device and names another that can read it; `"recognised"`-only extractors wait on battery. Each page has `method` and optional `label` (sheet name, recording minute; unpaged files are page 1).
- Statuses: `{ status: "empty" }`, or `"password-protected"`, `"unreadable"`, `"too-large"`, `"unavailable"` with an optional user-facing `reason`; set `truncated: true` when part of the file is omitted.
- **Isolation & limits**: Node network APIs (`fetch`, `net`, `dgram`, `dns`) are disabled, V8 heap is capped at 256 MB, timeout is 5 min, max file size is 50 MB, and at most 1,000 pages / 500,000 chars are kept. On macOS (outside another sandbox), `sandbox-exec` blocks child network and restricts writes to `os.tmpdir()` and `/private/var/folders`, and `taskpolicy` caps total memory at 1.5 GB; inside another sandbox only the memory limit applies; on Linux/Windows child programs have no OS network/memory cap (Linux raises `oom_score_adj`). Always pass `signal` to child programs.
- Built-in `file-text` reads PDFs, `.docx`, `.odt`, and `.xlsx` everywhere, recognises images and scanned PDFs on macOS, images on Linux with `tesseract`, and neither on Windows. Raise `version` to re-extract all files; verify with `sowuu dev check` and `sowuu read <file>`.

## Calling the user's agent

The built-in `agent-providers` extension delegates tasks to whichever agent (Claude Code, Codex, Antigravity, or Pi) the user configured, with no API key in your extension:

```json follow-ups/package.json
{
  "name": "follow-ups",
  "version": "0.1.0",
  "type": "module",
  "sowuu": {
    "title": "Follow-ups",
    "description": "Lists once a day which notes need a follow-up. Your agent reads them for that.",
    "api": 1,
    "collector": "collector.ts",
    "owns": ["follow-up"]
  }
}
```

```ts follow-ups/collector.ts
import { execFile } from "node:child_process";
import { defineCollector, sowuuCommand } from "@sowuu/sdk";

/** What a command prints. If it fails, its message says what the user can do. */
function sowuu(args: string[], input = ""): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(...sowuuCommand(args), (error, out, log) => {
      if (error) reject(new Error(log.trim() || error.message));
      else resolve(out.trim());
    });
    child.stdin?.end(input);
  });
}

async function askAgent(task: string): Promise<string> {
  const { root } = JSON.parse(await sowuu(["--json", "status"])) as { root: string };
  const script = `${root}/skills/agent-providers/scripts/run.ts`;
  return sowuu(["run", script, "--rights", "limited", "--minutes", "4"], task);
}

export default defineCollector((ctx) => {
  ctx.processor({
    id: "daily",
    title: "Daily follow-ups",
    watches: [],
    interval: 24 * 3600,
    async run() {
      const body = await askAgent(
        "Which notes in personal/note need a follow-up? Change nothing. List each with its path and one sentence that says why.",
      );
      return [{ path: "follow-up/today", title: "Follow-ups", body }];
    },
  });
});
```

- **Limited rights (`--rights limited`)**: Default for unattended work. The agent may edit user files under `personal` (synced across devices) and asks before sending or irreversible actions. Claude Code reads only the working directory (no shell or web) and searches files itself — pass anything it would not find. Codex can read all user files, run programs without network, search the web, and run read-only `sowuu` commands (`sowuu search`, `sowuu changes`). Antigravity and Pi refuse limited runs.
- **`--rights full`**: Acts as the user without asking; use only with explicit consent.
- **Structured output & safety**: Pass `--schema` (list every property in `required` and set `additionalProperties: false`) and validate the result. Keep untrusted external content out of prompts when unnecessary. Processor runs time out at 5 minutes, so keep `--minutes` shorter. Use `sowuuCommand(args)` from `@sowuu/sdk` to invoke Sowuu reliably even when it is not on `PATH`, and `windowsShell(path, args)` from `@sowuu/sdk` (returns `{ command, args, env }`) to run `.cmd`/`.bat` programs on Windows via `cmd.exe` with `windowsVerbatimArguments: true` and env-var argument passing so `%VAR%` and shell metacharacters are not interpreted. See `sowuu skills agent-providers` for all options.

## Settings

Declare extension-wide settings under `"settings"` in `package.json` using the same field definitions as inputs (add `"perDevice": true` for device-local paths). Read them anywhere with `await ctx.settings.get("name")` (or `host.settings.get("name")` in UI). Users edit them in Settings or with `sowuu ext set <id> key=value` (`key=` resets to default).

| Store      | Scope             | Readers             | Syncs                      |
| ---------- | ----------------- | ------------------- | -------------------------- |
| `params`   | One automatic run | Source              | Yes (including per-device) |
| `settings` | Whole extension   | All parts           | Yes unless `perDevice`     |
| `secrets`  | Device only       | Collector & scripts | Never                      |

Never decide which sources, types, processors, or actions to register based on a setting. Changing a setting reloads the extension (without rewriting stored resources unless your `version`/cursor includes it). Settings persist across removal.
