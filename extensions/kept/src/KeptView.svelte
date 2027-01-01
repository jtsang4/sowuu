<!--
  Shows a saved copy of an external link: plain status and trouble banners (keeping last good text
  visible), heading- and table-anchored changed passages, an inspectable count of small edits,
  and an inline version picker reading `original/versions.json`.
-->
<script lang="ts">
  import type { ViewerProps } from "@sowuu/sdk/ui";
  import { Button, Markdown, t } from "@sowuu/ui";
  import type { ChangedPassage, DiffReport } from "./diff.ts";
  import type { VersionManifest } from "./versions.ts";

  const { host, resource, markdown }: ViewerProps = $props();
  const meta = $derived(resource.meta);
  const details = $derived(
    meta.details && typeof meta.details === "object" && !Array.isArray(meta.details)
      ? (meta.details as Record<string, unknown>)
      : meta,
  );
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

  const watchLabel = $derived.by(() => {
    if (origin === "handed-in" && watching === "manual") {
      return fetchedAt ? t("Handed in on {date}", { date: formatDay(fetchedAt) }) : t("Handed in");
    }
    switch (watching) {
      case "pinned":
        return t("Watching kept on");
      case "cooling":
        return t("Checking once a day");
      case "stopped":
        return t("Automatic checks stopped after 30 quiet days");
      case "manual":
        return t("Not checked automatically");
      default:
        return t("Checking while in use");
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

  function passagePlace(p: ChangedPassage): string {
    const fileLabel = p.file === "comments.md" ? t("Comments") : "";
    return [fileLabel, p.section, t("line {n}", { n: p.line })].filter(Boolean).join(" · ");
  }
</script>

<div class="kept">
  <div class="bar">
    <span class="meta">
      {t("External material, data only")}
      {#if watchLabel}· {watchLabel}{/if}
      {#if origin === "handed-in" && watching !== "manual" && fetchedAt}
        · {t("Handed in on {date}", { date: formatDay(fetchedAt) })}
      {/if}
    </span>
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
              <div class="passage">
                <p class="place">{passagePlace(passage)}</p>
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
              </div>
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
                <div class="passage">
                  <p class="place">{passagePlace(edit)}</p>
                  <div class="lines">
                    {#each edit.removed as line, ri (ri)}
                      <div class="line del">- {line}</div>
                    {/each}
                    {#each edit.added as line, ai (ai)}
                      <div class="line add">+ {line}</div>
                    {/each}
                  </div>
                </div>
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
              <div class="passage">
                <p class="place">{passagePlace(edit)}</p>
                <div class="lines">
                  {#each edit.removed as line, ri (ri)}
                    <div class="line del">- {line}</div>
                  {/each}
                  {#each edit.added as line, ai (ai)}
                    <div class="line add">+ {line}</div>
                  {/each}
                </div>
              </div>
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
      <Markdown {...markdown} text={historical.text} uri={resource.uri} />
    {:else if resource.body.trim()}
      <Markdown {...markdown} text={resource.body} uri={resource.uri} />
    {/if}
  {/await}
</div>

<style>
  .kept {
    display: grid;
    gap: 16px;
  }
  .bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .meta {
    font-size: 12px;
    line-height: 17px;
    color: var(--faint);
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
