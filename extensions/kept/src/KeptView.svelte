<!--
  Shows a saved copy of an external link: plain status and trouble banners (keeping last good text
  visible), heading- and table-anchored changed passages, an inspectable count of small edits,
  and an inline version picker reading `original/versions.json`.
-->
<script lang="ts">
  import type { ViewerProps } from "@sowuu/sdk/ui";
  import { ago, Button, Markdown, t } from "@sowuu/ui";
  import { describePassage } from "./diff.ts";
  import type { ChangedPassage, DiffReport, PassageDetail } from "./diff.ts";
  import type { VersionManifest } from "./versions.ts";

  const { host, resource, markdown }: ViewerProps = $props();
  const meta = $derived(resource.meta);
  const details = $derived(
    meta.details && typeof meta.details === "object" && !Array.isArray(meta.details)
      ? (meta.details as Record<string, unknown>)
      : meta,
  );
  const url = $derived(typeof meta.url === "string" ? meta.url : "");
  const serviceId = $derived(
    typeof details.service === "string"
      ? details.service
      : typeof meta.service === "string"
        ? meta.service
        : "",
  );
  const serviceName = $derived.by(() => {
    const raw = typeof details.serviceTitle === "string" ? details.serviceTitle : "";
    if (raw) return t(raw);
    switch (serviceId) {
      case "feishu":
        return t("Feishu");
      case "github":
        return "GitHub";
      case "gitlab":
        return "GitLab";
      case "web":
        return t("Web");
      default:
        return serviceId;
    }
  });
  const checkedAt = $derived(typeof details.checked === "string" ? details.checked : "");
  const checkedLabel = $derived.by(() => {
    if (origin === "handed-in" && watching === "manual") {
      return fetchedAt ? t("Handed in on {date}", { date: formatDay(fetchedAt) }) : t("Handed in");
    }
    if (!checkedAt) return "";
    const ms = Date.parse(checkedAt);
    if (Number.isNaN(ms)) return "";
    return t("Checked {time}", { time: ago(ms) });
  });
  const status = $derived(typeof meta.status === "string" ? meta.status : "ok");
  const errorText = $derived(typeof details.error === "string" ? details.error : "");
  const loginCommand = $derived(
    typeof details.loginCommand === "string" ? details.loginCommand : "",
  );
  const movedTo = $derived(typeof details.movedTo === "string" ? details.movedTo : "");
  const note = $derived(typeof details.note === "string" ? details.note : "");
  const watching = $derived(typeof meta.watching === "string" ? meta.watching : "active");
  const origin = $derived(typeof details.origin === "string" ? details.origin : "fetched");
  const fetchedAt = $derived(typeof details.fetched === "string" ? details.fetched : "");
  const unseen = $derived(status === "changed");
  const smallCount = $derived(typeof details.smallEdits === "number" ? details.smallEdits : 0);

  let smallExpandedFor = $state("");
  let versionChoice = $state<{ uri: string; id: string }>({ uri: "", id: "current" });
  const showSmall = $derived(smallExpandedFor === resource.uri);
  const selectedId = $derived(versionChoice.uri === resource.uri ? versionChoice.id : "current");

  function toggleSmall() {
    smallExpandedFor = showSmall ? "" : resource.uri;
  }

  function selectVersion(id: string) {
    versionChoice = { uri: resource.uri, id };
  }

  function smallCountLabel(n: number): string {
    return n === 1 ? t("1 small edit") : t("{n} small edits", { n });
  }

  function smallOnlyLabel(n: number): string {
    return n === 1
      ? t("1 small edit since the last notable change")
      : t("{n} small edits since the last notable change", { n });
  }

  function morePassagesLabel(n: number): string {
    return n === 1 ? t("1 more changed passage") : t("{n} more changed passages", { n });
  }

  function isChinese(): boolean {
    return typeof document !== "undefined" && document.documentElement.lang.startsWith("zh");
  }

  function formatDay(iso: string): string {
    if (!iso) return "";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return iso.slice(0, 10);
    return new Intl.DateTimeFormat(isChinese() ? "zh-CN" : "en-GB", {
      day: "numeric",
      month: "long",
    }).format(date);
  }

  function formatDateTime(iso: string): string {
    if (!iso) return "";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return iso.slice(0, 16);
    return new Intl.DateTimeFormat(isChinese() ? "zh-CN" : "en-GB", {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    }).format(date);
  }

  const diffPromise = $derived.by(async (): Promise<DiffReport | null> => {
    if (!resource.files.some((f) => f.path === "original/diff.json")) return null;
    const raw = await host.readFile(resource, "original/diff.json");
    if (!raw) return null;
    try {
      return JSON.parse(raw) as DiffReport;
    } catch {
      return null;
    }
  });

  const manifestPromise = $derived.by(async (): Promise<VersionManifest | null> => {
    if (!resource.files.some((f) => f.path === "original/versions.json")) return null;
    const raw = await host.readFile(resource, "original/versions.json");
    if (!raw) return null;
    try {
      return JSON.parse(raw) as VersionManifest;
    } catch {
      return null;
    }
  });

  const selectedVersionPromise = $derived.by(
    async (): Promise<{ text: string; at: string; origin: string } | null> => {
      if (selectedId === "current") return null;
      const manifest = await manifestPromise;
      const entry = manifest?.versions.find((v) => v.id === selectedId);
      if (!entry) return null;
      const text = await host.readFile(resource, entry.file);
      if (text === null) return null;
      return { text, at: entry.at, origin: entry.origin };
    },
  );

  function stripLeadingTitle(text: string, heading: string): string {
    const lines = text.replace(/^\s+/, "").split(/\r?\n/);
    const first = lines[0]?.trim() ?? "";
    const match = /^#\s+(.+)$/.exec(first);
    if (!match) return text;
    const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
    if (norm(match[1]!) !== norm(heading)) return text;
    let i = 1;
    while (i < lines.length && lines[i]!.trim() === "") i++;
    return lines.slice(i).join("\n");
  }

  const watchLabel = $derived.by(() => {
    switch (watching) {
      case "cooling":
        return t("Checking once a day");
      case "stopped":
        return t("Automatic checks stopped");
      case "manual":
        return origin === "handed-in" ? "" : t("Not checked automatically");
      default:
        return "";
    }
  });

  const troubleHeading = $derived.by(() => {
    switch (status) {
      case "login-expired":
        return t("Login expired. Showing the last saved copy.");
      case "no-access":
        return t("No access right now. Showing the last saved copy.");
      case "moved":
        return t("This page moved. Showing the last saved copy.");
      case "unavailable":
        return t("Cannot check on this device. Showing the last saved copy.");
      case "error":
        return t("Last check failed. Showing the last saved copy.");
      default:
        return "";
    }
  });

  function commentStatusLabel(status: string | undefined): string {
    switch (status) {
      case "resolved":
        return t("Resolved");
      case "approved":
        return t("Approved");
      case "changes_requested":
        return t("Changes requested");
      case "dismissed":
        return t("Dismissed");
      default:
        return "";
    }
  }

  function passagePlace(p: ChangedPassage, details: PassageDetail[]): string {
    if (p.file === "comments.md") return t("Comments");
    if (p.section && p.section.trim().toLowerCase() !== resource.title.trim().toLowerCase()) {
      return p.section;
    }
    if (details.length === 0) return t("line {n}", { n: p.line });
    return "";
  }
</script>

{#snippet renderPassage(passage: ChangedPassage)}
  {const details = $derived(describePassage(passage))}
  {const place = $derived(passagePlace(passage, details))}
  <div class="passage">
    {#if place}<p class="place">{place}</p>{/if}
    {#if details.length > 0}
      <div class="detail-list">
        {#each details as detail, di (di)}
          {#if detail.kind === "cell"}
            {const label = $derived([detail.row, detail.column].filter(Boolean).join(" · "))}
            <p class="cell-change">
              {#if label}<span class="cell-label">{label}:</span>{/if}
              <del class="mark-del">{detail.before}</del>
              <span class="arrow" aria-hidden="true">→</span>
              <ins class="mark-add">{detail.after}</ins>
            </p>
          {:else if detail.kind === "row"}
            <p class="cell-change">
              <span class={detail.op === "added" ? "mark-add" : "mark-del"}>
                {detail.op === "added" ? t("Added row") : t("Removed row")}
              </span>
              <span class="row-summary">
                {detail.cells
                  .map((c) => (c.column ? `${c.column}: ${c.value}` : c.value))
                  .join(" · ")}
              </span>
            </p>
          {:else if detail.kind === "sentence"}
            <p class="sentence-diff">
              {#each detail.tokens as tok, ti (ti)}
                {#if tok.op === "del"}
                  <del class="mark-del">{tok.text}</del>
                {:else if tok.op === "add"}
                  <ins class="mark-add">{tok.text}</ins>
                {:else}
                  {tok.text}
                {/if}
              {/each}
            </p>
          {:else if detail.kind === "comment"}
            {const statusWord = $derived(commentStatusLabel(detail.status))}
            <div class="comment-diff">
              <p class="comment-head">
                {#if detail.author}<span class="comment-author">{detail.author}</span>{/if}
                {#if detail.time}<span class="comment-meta">{detail.time}</span>{/if}
                {#if statusWord}<span class="comment-badge">{statusWord}</span>{/if}
              </p>
              {#if detail.quote}
                <blockquote class="comment-quote">{detail.quote}</blockquote>
              {/if}
              {#if detail.tokens}
                <p class="sentence-diff">
                  {#each detail.tokens as tok, ti (ti)}
                    {#if tok.op === "del"}
                      <del class="mark-del">{tok.text}</del>
                    {:else if tok.op === "add"}
                      <ins class="mark-add">{tok.text}</ins>
                    {:else}
                      {tok.text}
                    {/if}
                  {/each}
                </p>
              {:else if detail.body}
                <p class={["comment-body", detail.op === "removed" && "mark-del"]}>
                  {detail.body}
                </p>
              {/if}
            </div>
          {/if}
        {/each}
      </div>
    {:else}
      <div class="lines">
        {#if passage.tableHeader}
          {#each passage.tableHeader as headerLine, hi (hi)}
            <div class="line ctx">{headerLine}</div>
          {/each}
        {/if}
        {#each passage.removed.slice(0, 6) as line, ri (ri)}
          <div class="line del">- {line}</div>
        {/each}
        {#each passage.added.slice(0, 6) as line, ai (ai)}
          <div class="line add">+ {line}</div>
        {/each}
      </div>
    {/if}
  </div>
{/snippet}

<div class="kept">
  <div class="source-bar">
    {#if url}
      <a href={url} class="source-link">{url}</a>
    {/if}
    <p class="source-meta">
      {[serviceName, checkedLabel, watchLabel].filter(Boolean).join(" · ")}
    </p>
  </div>

  {#if troubleHeading}
    <section class="trouble" aria-label={t("Problem checking this link")}>
      <p class="trouble-title">{troubleHeading}</p>
      {#if
        errorText &&
        !(status === "login-expired" && loginCommand) &&
        !(status === "moved" && movedTo)
      }
        <p class="trouble-detail">{t(errorText)}</p>
      {/if}
      {#if loginCommand}
        <p class="trouble-hint">
          {t("Sign in again with:")}
          <code>{loginCommand}</code>
        </p>
      {/if}
      {#if movedTo}
        <p class="trouble-hint">
          {t("New address:")}
          <code>{movedTo}</code>
        </p>
      {/if}
      {#if status === "login-expired" || status === "no-access"}
        <p class="trouble-hint">
          {t("If access stays blocked, you can still hand in a copy from a file.")}
        </p>
      {/if}
    </section>
  {/if}

  {#if note}
    <p class="note">{note}</p>
  {/if}

  {#await diffPromise then diff}
    {#if diff && (diff.passages.length > 0 || diff.smallEdits.length > 0 || smallCount > 0)}
      {#if unseen && diff.passages.length > 0}
        <section class="changes" aria-label={t("Changed passages")}>
          <div class="changes-head">
            <span class="changes-title">
              {t("Changed on {date}", { date: formatDay(diff.at) })}
            </span>
            {#if smallCount > 0 || diff.smallEdits.length > 0}
              <Button kind="ghost" onclick={toggleSmall}>
                {showSmall
                  ? t("Hide small edits")
                  : smallCountLabel(Math.max(smallCount, diff.smallEdits.length))}
              </Button>
            {/if}
          </div>
          <div class="passage-list">
            {#each
              diff.passages.slice(0, 8) as passage, idx (passage.file +
              ":" +
              passage.line +
              ":" +
              idx)
            }
              {@render renderPassage(passage)}
            {/each}
            {#if diff.passages.length > 8}
              <p class="more">
                {morePassagesLabel(diff.passages.length - 8)}
              </p>
            {/if}
          </div>
          {#if showSmall && diff.smallEdits.length > 0}
            <div class="small-list">
              <p class="small-heading">{t("Small edits (typos and spacing)")}</p>
              {#each
                diff.smallEdits.slice(0, 8) as edit, idx (edit.file + ":s:" + edit.line + ":" + idx)
              }
                {@render renderPassage(edit)}
              {/each}
            </div>
          {/if}
        </section>
      {:else if smallCount > 0 || diff.smallEdits.length > 0}
        <div class="small-only">
          <span>
            {smallOnlyLabel(Math.max(smallCount, diff.smallEdits.length))}
          </span>
          {#if diff.smallEdits.length > 0}
            <Button kind="ghost" onclick={toggleSmall}>
              {showSmall ? t("Hide small edits") : t("Show small edits")}
            </Button>
          {/if}
        </div>
        {#if showSmall && diff.smallEdits.length > 0}
          <div class="small-list">
            {#each
              diff.smallEdits.slice(0, 8) as edit, idx (edit.file + ":so:" + edit.line + ":" + idx)
            }
              {@render renderPassage(edit)}
            {/each}
          </div>
        {/if}
      {/if}
    {/if}
  {/await}

  {#await manifestPromise then manifest}
    {#if manifest && manifest.versions.length > 1}
      <div class="versions">
        <label class="versions-label">
          <span>{t("Saved version")}</span>
          <select
            class="versions-select"
            value={selectedId}
            onchange={(e) => selectVersion(e.currentTarget.value)}
          >
            <option value="current">
              {t("Current ({n} saved)", { n: manifest.versions.length })}
            </option>
            {#each manifest.versions.toReversed() as entry (entry.id)}
              <option value={entry.id}>
                {formatDateTime(entry.at)}{entry.origin === "handed-in"
                  ? ` · ${t("Handed in")}`
                  : ""}
              </option>
            {/each}
          </select>
        </label>
        {#if selectedId !== "current"}
          <Button kind="ghost" onclick={() => selectVersion("current")}>
            {t("Back to current")}
          </Button>
        {/if}
      </div>
    {/if}
  {/await}

  {#await selectedVersionPromise then historical}
    {#if historical}
      <p class="viewing-old">
        {t("Viewing version from {date}", { date: formatDateTime(historical.at) })}
        {#if historical.origin === "handed-in"}· {t("Handed in")}{/if}
      </p>
      <Markdown
        {...markdown}
        text={stripLeadingTitle(historical.text, resource.title)}
        uri={resource.uri}
      />
    {:else if resource.body.trim()}
      <Markdown
        {...markdown}
        text={stripLeadingTitle(resource.body, resource.title)}
        uri={resource.uri}
      />
    {/if}
  {/await}
</div>

<style>
  .kept {
    display: grid;
    gap: 16px;
  }
  .source-bar {
    display: grid;
    gap: 4px;
    padding-bottom: 12px;
    border-bottom: 1px solid var(--line);
  }
  .source-link {
    font-size: 13px;
    line-height: 19px;
    color: var(--accent);
    text-decoration: none;
    overflow-wrap: anywhere;
    user-select: text;
  }
  .source-link:hover {
    text-decoration: underline;
  }
  .source-meta {
    font-size: 12px;
    line-height: 17px;
    color: var(--muted);
  }
  .trouble {
    display: grid;
    gap: 6px;
    padding: 12px 14px;
    border-radius: 9px;
    background: var(--warn-soft);
    box-shadow: inset 0 0 0 1px var(--warn-line);
  }
  .trouble-title {
    font-weight: 600;
    color: var(--ink);
  }
  .trouble-detail,
  .trouble-hint {
    font-size: 12px;
    line-height: 18px;
    color: var(--muted);
    overflow-wrap: anywhere;
  }
  .trouble-hint code {
    font-family: var(--mono);
    font-size: 12px;
    padding: 1px 5px;
    border-radius: 4px;
    background: var(--sunken);
    color: var(--ink);
  }
  .note {
    font-size: 12px;
    color: var(--muted);
  }
  .changes {
    display: grid;
    gap: 10px;
    padding: 14px;
    border-radius: 9px;
    background: var(--raised);
    box-shadow: inset 0 0 0 1px var(--line);
  }
  .changes-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
  }
  .changes-title {
    font-weight: 600;
    color: var(--ink);
  }
  .passage-list,
  .small-list {
    display: grid;
    gap: 10px;
  }
  .passage {
    display: grid;
    gap: 4px;
  }
  .place {
    font-size: 12px;
    line-height: 17px;
    color: var(--muted);
  }
  .detail-list {
    display: grid;
    gap: 8px;
  }
  .cell-change {
    display: flex;
    align-items: baseline;
    gap: 6px;
    flex-wrap: wrap;
    padding: 8px 10px;
    border-radius: 7px;
    background: var(--sunken);
    font-size: 13px;
    line-height: 20px;
    color: var(--ink);
  }
  .cell-label {
    font-weight: 500;
    color: var(--ink);
  }
  .arrow {
    color: var(--faint);
  }
  .row-summary {
    color: var(--muted);
  }
  .sentence-diff {
    padding: 8px 10px;
    border-radius: 7px;
    background: var(--sunken);
    font-size: 13px;
    line-height: 21px;
    color: var(--ink);
    overflow-wrap: anywhere;
  }
  .mark-del {
    text-decoration: line-through;
    text-decoration-color: color-mix(in oklch, var(--danger) 70%, transparent);
    background: color-mix(in oklch, var(--danger) 15%, transparent);
    color: var(--ink);
    padding: 1px 4px;
    border-radius: 4px;
  }
  .mark-add {
    text-decoration: none;
    background: color-mix(in oklch, var(--ok) 18%, transparent);
    color: var(--ink);
    padding: 1px 4px;
    border-radius: 4px;
    font-weight: 500;
  }
  .comment-diff {
    display: grid;
    gap: 6px;
    padding: 9px 11px;
    border-radius: 7px;
    background: var(--sunken);
    font-size: 13px;
    line-height: 20px;
    color: var(--ink);
  }
  .comment-head {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    font-size: 12px;
    line-height: 17px;
  }
  .comment-author {
    font-weight: 600;
    color: var(--ink);
  }
  .comment-meta {
    color: var(--faint);
  }
  .comment-badge {
    font-size: 11px;
    padding: 1px 6px;
    border-radius: 99px;
    background: color-mix(in oklch, var(--ok) 16%, transparent);
    color: var(--ink);
  }
  .comment-quote {
    margin: 0;
    padding-left: 10px;
    border-left: 2px solid var(--line-strong);
    color: var(--muted);
    font-size: 12px;
  }
  .comment-body {
    color: var(--ink);
    overflow-wrap: anywhere;
  }
  .lines {
    border-radius: 7px;
    background: var(--sunken);
    padding: 8px 10px;
    font-family: var(--mono);
    font-size: 12px;
    line-height: 18px;
    overflow-x: auto;
  }
  .line {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    padding: 1px 4px;
    border-radius: 3px;
  }
  .line.ctx {
    color: var(--faint);
  }
  .line.del {
    background: color-mix(in oklch, var(--danger) 14%, transparent);
    color: var(--ink);
  }
  .line.add {
    background: color-mix(in oklch, var(--ok) 14%, transparent);
    color: var(--ink);
  }
  .small-heading,
  .more {
    font-size: 12px;
    color: var(--muted);
  }
  .small-only {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 12px;
    border-radius: 7px;
    background: var(--sunken);
    font-size: 12px;
    color: var(--muted);
  }
  .versions {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }
  .versions-label {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: 12px;
    color: var(--muted);
  }
  .versions-select {
    height: 28px;
    padding: 0 8px;
    border-radius: var(--radius);
    border: 1px solid var(--line-strong);
    background: var(--raised);
    color: var(--ink);
    font-size: 12px;
    font-family: var(--sans);
  }
  .viewing-old {
    padding: 8px 12px;
    border-radius: 7px;
    background: var(--sunken);
    font-size: 12px;
    color: var(--muted);
  }
</style>
