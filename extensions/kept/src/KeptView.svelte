<!--
  A saved copy: where it is from and how current it is, what keeps it from being current, what changed
  since the person last looked, and its earlier versions.
-->
<script lang="ts">
  import type { Values } from "@sowuu/sdk";
  import type { ViewerProps } from "@sowuu/sdk/ui";
  import { ago, Button, Markdown, t } from "@sowuu/ui";
  import { compare, describePassage } from "./diff.ts";
  import type { ChangedPassage, PassageDetail } from "./diff.ts";
  import { commentsOf, fileOf, settle, timeOf, versionsIn } from "./versions.ts";
  import type { Version } from "./versions.ts";

  const { host, resource, markdown }: ViewerProps = $props();
  const meta = $derived(resource.meta);
  const details = $derived((meta.details ?? {}) as Values);
  const trouble = $derived(details.trouble as Values | undefined);
  const textIn = (values: Values | undefined, name: string): string => {
    const value = values?.[name];
    return typeof value === "string" ? value : "";
  };
  const checked = $derived(textIn(details, "checked"));
  const note = $derived(textIn(details, "note"));
  const versions = $derived(settle(versionsIn(resource.files.map((f) => f.path))));
  const latest = $derived(versions.at(-1));
  const isChecking = $derived(meta.checking !== "Off" && details.quiet !== true);
  // While it is checked, the line above names the missing login of a program.
  const hasHeaderLogin = $derived(isChecking && Boolean(trouble?.login));
  const pageTrouble = $derived(hasHeaderLogin ? undefined : trouble);

  const statusLine = $derived.by(() =>
    [
      checked && t("Checked {time}", { time: ago(Date.parse(checked)) }),
      latest?.handed && handedLabel(latest),
      details.quiet === true &&
        t(
          "Automatic checks stopped because nobody named it for 30 days. Name it to your agent again.",
        ),
    ]
      .filter(Boolean)
      .join(" · "),
  );

  function handedLabel(version: Version): string {
    const date = formatDay(timeOf(version));
    return version.isDated
      ? t("Handed in as the text of {date}", { date })
      : t("Handed in on {date}", { date });
  }

  // Seen happens by looking: a change stays for this visit and is not shown at the next one.
  const seenKey = (uri: string) => `sowuu:kept:seen:${uri}`;
  const shownNow = new Map<string, boolean>();

  function isUnseen(uri: string, version: string): boolean {
    const key = `${uri}::${version}`;
    const known = shownNow.get(key);
    if (known !== undefined) return known;
    let isSeen = false;
    try {
      isSeen = localStorage.getItem(seenKey(uri)) === version;
      if (!isSeen) localStorage.setItem(seenKey(uri), version);
    } catch {
      // Without a storage, it is shown each time.
    }
    shownNow.set(key, !isSeen);
    return !isSeen;
  }

  const shownUri = $derived(resource.uri);
  $effect(() => {
    // Only leaving the page ends the visit, not a check that brings the same page again.
    const uri = shownUri;
    return () => {
      for (const key of shownNow.keys()) if (key.startsWith(`${uri}::`)) shownNow.delete(key);
    };
  });

  let versionChoice = $state<{ uri: string; id: string }>({ uri: "", id: "current" });
  const selectedId = $derived(versionChoice.uri === resource.uri ? versionChoice.id : "current");

  function selectVersion(id: string) {
    versionChoice = { uri: resource.uri, id };
  }

  function morePassagesLabel(n: number): string {
    return n === 1 ? t("1 more changed passage") : t("{n} more changed passages", { n });
  }

  function isChinese(): boolean {
    return typeof document !== "undefined" && document.documentElement.lang.startsWith("zh");
  }

  const momentOf = (at: string) => new Date(at.includes("T") ? at : `${at}T12:00:00`);

  function formatDay(at: string): string {
    return new Intl.DateTimeFormat(isChinese() ? "zh-CN" : "en-GB", {
      day: "numeric",
      month: "long",
    }).format(momentOf(at));
  }

  function formatVersion(version: Version): string {
    const at = timeOf(version);
    return new Intl.DateTimeFormat(isChinese() ? "zh-CN" : "en-GB", {
      day: "numeric",
      month: "short",
      ...(at.includes("T") && { hour: "2-digit", minute: "2-digit" }),
    }).format(momentOf(at));
  }

  async function read(version: Version) {
    const [text, comments] = await Promise.all([
      host.readFile(resource, fileOf(version.name)),
      resource.files.some((f) => f.path === commentsOf(version.name))
        ? host.readFile(resource, commentsOf(version.name))
        : "",
    ]);
    return text === null ? null : { text, comments: comments ?? "" };
  }

  const changePromise = $derived.by(async () => {
    const before = versions.at(-2);
    if (!latest || !before) return null;
    const [old, now] = await Promise.all([read(before), read(latest)]);
    return old && now ? { version: latest, passages: compare(old, now) } : null;
  });

  const selectedPromise = $derived.by(async () => {
    const version = versions.find((v) => v.name === selectedId);
    const found = version && (await read(version));
    return version && found ? { version, text: found.text } : null;
  });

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

  const troubleHeading = $derived.by(() => {
    switch (pageTrouble?.kind) {
      case undefined:
        return "";
      case "login":
        return t("Login needed. Showing the last saved copy.");
      case "refused":
        return t("No access right now. Showing the last saved copy.");
      case "gone":
        return t("The page no longer exists there. Showing the last saved copy.");
      case "moved":
        return t("This page moved. Showing the last saved copy.");
      case "doubt":
        return t("The last answer looks wrong. Showing the last saved copy.");
      default:
        return t("Last check failed. Showing the last saved copy.");
    }
  });

  function sayTrouble(text: string): string {
    let match: RegExpExecArray | null;
    if ((match = /^The site answered with HTTP (\d+)\.$/.exec(text)))
      return t("The site answered with HTTP {status}.", { status: match[1]! });
    if ((match = /^The page could not be read: (.+)$/.exec(text)))
      return t("The page could not be read: {reason}", { reason: t(match[1]!) });
    if ((match = /^The answer looks like an error: (.+)$/.exec(text)))
      return t("The answer looks like an error: {sample}", { sample: match[1]! });
    if ((match = /^The page has much less text than before: (.+)$/.exec(text)))
      return t("The page has much less text than before: {sample}", { sample: match[1]! });
    if ((match = /^The address leads to a file \((.+)\), not to a page of text\.$/.exec(text)))
      return t("The address leads to a file ({type}), not to a page of text.", {
        type: match[1]!,
      });
    return t(text);
  }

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
  {const hidden = $derived(
    Math.max(0, passage.removed.length - 6) + Math.max(0, passage.added.length - 6),
  )}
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
        {#if hidden > 0}<div class="line ctx">{t("{n} more lines", { n: hidden })}</div>{/if}
      </div>
    {/if}
  </div>
{/snippet}

<div class="kept">
  {#if statusLine}
    <p class="source-meta">{statusLine}</p>
  {/if}

  {#if hasHeaderLogin}
    <p class="note">{t("You can also give your agent the text of the page in a file.")}</p>
  {:else if pageTrouble}
    <section class="trouble" aria-label={t("Problem checking this link")}>
      <p class="trouble-title">{troubleHeading}</p>
      {#if pageTrouble.to}
        <p class="trouble-hint">
          {t("New address:")}
          <code>{pageTrouble.to}</code>
        </p>
      {:else if pageTrouble.kind === "doubt" || pageTrouble.kind === "failed"}
        <p class="trouble-detail">{sayTrouble(textIn(pageTrouble, "text"))}</p>
      {/if}
      {#if pageTrouble.kind !== "failed"}
        <p class="trouble-hint">
          {t("You can also give your agent the text of the page in a file.")}
        </p>
      {/if}
    </section>
  {/if}

  {#if note}
    <p class="note">{t(note)}</p>
  {/if}

  {#await changePromise then change}
    {#if change && change.passages.length > 0 && isUnseen(resource.uri, change.version.name)}
      <section class="changes" aria-label={t("Changed passages")}>
        <div class="changes-head">
          <span class="changes-title">
            {t("Changed on {date}", { date: formatDay(timeOf(change.version)) })}
          </span>
        </div>
        <div class="passage-list">
          {#each change.passages.slice(0, 8) as passage (`${passage.file}:${passage.line}`)}
            {@render renderPassage(passage)}
          {/each}
          {#if change.passages.length > 8}
            <p class="more">{morePassagesLabel(change.passages.length - 8)}</p>
          {/if}
        </div>
      </section>
    {/if}
  {/await}

  {#if versions.length > 1}
    <div class="versions">
      <label class="versions-label">
        <span>{t("Saved version")}</span>
        <select
          class="versions-select"
          value={selectedId}
          onchange={(e) => selectVersion(e.currentTarget.value)}
        >
          <option value="current">{t("Current ({n} saved)", { n: versions.length })}</option>
          {#each versions.toReversed() as version (version.name)}
            <option value={version.name}>
              {formatVersion(version)}{version.handed ? ` · ${t("Handed in")}` : ""}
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

  {#await selectedPromise then selected}
    {#if selected}
      <p class="viewing-old">
        {t("Viewing version from {date}", { date: formatVersion(selected.version) })}
        {#if selected.version.handed}· {t("Handed in")}{/if}
      </p>
    {/if}
    {const text = $derived(stripLeadingTitle(selected?.text ?? resource.body, resource.title))}
    {#if text.trim()}
      <Markdown {...markdown} {text} uri={resource.uri} />
    {/if}
  {/await}
</div>

<style>
  .kept {
    display: grid;
    gap: 16px;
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
  .passage-list {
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
  .more {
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
