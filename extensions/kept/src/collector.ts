/**
 * Collector for `kept`:
 * - `kept/service` source: one subscription per service (feishu, github, gitlab, web, or custom),
 *   checking active URLs every 4 hours, cooling URLs daily, stopping after 30 quiet days, and
 *   preserving last good text on expired logins, 403, 404, or login forms.
 * - `offers` processor: watches conversations and notes to wake cited items and offer keeping
 *   unkept URLs that the person's own messages named in a second conversation (one grouped offer
 *   per service on Overview; a "no" is remembered).
 * - Collector actions: `keep` on `kept/offers`, and `checkNow` on `kept`.
 */
import { createHash } from "node:crypto";
import { dirname } from "node:path";
import { defineCollector, Unavailable } from "@sowuu/sdk";
import type {
  ActionResult,
  CollectorContext,
  ProcessorOutput,
  Resource,
  SourceContent,
  UpstreamItem,
} from "@sowuu/sdk";
import { composeSnapshot, composeStatusOnly } from "./compose.ts";
import { fetchMatched, resolveProgram } from "./fetch.ts";
import { allRules, matchRule, serviceTitle } from "./rules.ts";
import { ensureServiceSubscription, runSubscriptionNow, statusRoot } from "./sowuu.ts";
import { isDueForBackgroundCheck, LocalStore, watchPhaseOf } from "./state.ts";
import type { WatchedItem } from "./state.ts";
import { urlKey, urlsInText, urlsInUserMessages } from "./urls.ts";

const hashOf = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

export function itemIdFor(service: string, url: string, safeId: (t: string) => string): string {
  return `${service}/${safeId(urlKey(url))}`;
}

interface PendingAction {
  kind: "snapshot" | "status";
  item: WatchedItem;
  content: SourceContent;
  stagedReceipt?: string;
}

function buildOfferBody(
  serviceName: string,
  program: string | null,
  deviceName: string,
  entries: { url: string; sessions: number }[],
): string {
  const lines = [
    program
      ? `You named these ${serviceName} links in more than one conversation. Keep readable copies and check them while they are in use using \`${program}\` on ${deviceName}?`
      : `You named these web pages in more than one conversation. Keep readable copies and check them while they are in use?`,
    "",
    ...entries.map((e) => `- ${e.url} (named in ${e.sessions} conversations)`),
  ];
  if (program) {
    lines.push(
      "",
      `Approving once covers future ${serviceName} links you give an agent on ${deviceName}.`,
    );
  }
  return lines.join("\n");
}

function listFromMeta(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === "string" && v.length > 0);
}

export default defineCollector((ctx: CollectorContext) => {
  const pendingByService = new Map<string, Map<string, PendingAction>>();

  ctx.source({
    id: "service",
    title: "Saved copies",
    description: "Checks links you kept for this service while they are in use.",
    writes: "kept",
    relation: "followed",
    // Check a few times a day (every 4 hours) while active; cooling items wait 24 hours.
    interval: 4 * 3600,
    params: {
      service: {
        type: "string",
        required: true,
        label: "Service",
        description: "feishu, github, gitlab, web, or a custom rule service name",
      },
    },

    async changes({ params, cursor, signal }) {
      const service = typeof params.service === "string" ? params.service.trim() : "";
      const localDir = await ctx.localDir();
      const local = new LocalStore(localDir);
      const rules = allRules(localDir);
      const now = Date.now();
      const nowIso = new Date(now).toISOString();

      // If the previous pass staged login-expired status banners with `more: true`, surface Unavailable now.
      if (typeof cursor === "string" && cursor.startsWith("login-error:")) {
        const payload = JSON.parse(cursor.slice("login-error:".length)) as {
          message: string;
          hint?: string;
        };
        throw new Unavailable(payload.message, payload.hint);
      }

      // Clear staged receipts that Sowuu already committed on the previous batch.
      if (typeof cursor === "string" && cursor.startsWith("committed:")) {
        const committed = new Set(cursor.slice("committed:".length).split(",").filter(Boolean));
        for (const item of local.listByService(service)) {
          let dirty = false;
          if (item.staged && committed.has(item.staged.receipt)) {
            delete item.staged;
            dirty = true;
          }
          if (item.stagedStatus && committed.has(item.stagedStatus.receipt)) {
            delete item.stagedStatus;
            dirty = true;
          }
          if (dirty) local.saveItem(item);
        }
      }

      // Sync user-chosen pin/watch toggles from stored resources (which may have been clicked on another device).
      const storedResources = await ctx.resources.list(`kept/${service}`);
      const storedById = new Map<string, Resource>();
      for (const summary of storedResources) {
        const id = summary.uri.slice("sowuu://personal/kept/".length);
        const item = local.getById(id);
        if (item) {
          let dirty = false;
          const isPinned = summary.meta.watching === "pinned";
          if (isPinned !== item.pinned) {
            item.pinned = isPinned;
            dirty = true;
          }
          if (
            summary.meta.watching === "stopped" &&
            item.watch &&
            watchPhaseOf(item, now) !== "stopped"
          ) {
            item.watch = false;
            dirty = true;
          } else if (
            (summary.meta.watching === "active" || summary.meta.watching === "pinned") &&
            !item.watch
          ) {
            item.watch = true;
            item.lastUsed = now;
            dirty = true;
          }
          if (dirty) local.saveItem(item);
        }
      }

      // Pick up cross-device requests queued on `kept/offers/<service>` only if this device approved the service.
      const offer = await ctx.resources.read(`sowuu://personal/kept/offers/${service}`);
      if (offer && local.isApproved(service)) {
        const requested = listFromMeta(offer.meta.requested);
        for (const rawUrl of requested) {
          try {
            const matched = matchRule(rawUrl, rules);
            if (matched.rule.service !== service) continue;
            const id = itemIdFor(service, matched.url, (text) => ctx.safeId(text));
            if (!local.getById(id)) {
              local.saveItem({
                id,
                url: matched.url,
                service,
                ruleId: matched.rule.id,
                watch: true,
                pinned: false,
                keptAt: now,
                lastChecked: 0,
                lastUsed: now,
                lastStatus: "ok",
              });
            }
          } catch {
            // Never run unapproved or invalid hosts.
          }
        }
      }

      const items = local.listByService(service);
      const hasWatched = items.some((i) => i.watch);
      if (service !== "web" && hasWatched && !local.isApproved(service)) {
        throw new Unavailable(
          `Checking ${serviceTitle(service, localDir)} is not approved on ${ctx.device.name}. Ask your agent to approve it here.`,
          "sowuu skills kept",
        );
      }

      let contextDir = "";
      try {
        contextDir = (await statusRoot(signal)).root;
      } catch {
        // Fallback if daemon status call is unavailable.
      }

      const prepared = new Map<string, PendingAction>();
      const upstream: UpstreamItem[] = [];
      const deleted: string[] = [];
      const receipts: string[] = [];
      let loginFailure: { message: string; hint?: string } | null = null;

      for (const item of items) {
        signal.throwIfAborted();
        const uri = `sowuu://personal/kept/${item.id}`;
        const existing = storedById.get(item.id) ?? (await ctx.resources.read(uri));
        if (existing) storedById.set(item.id, existing);

        // 1. Apply any staged fetch or handed-in copy first.
        if (item.staged) {
          const phase = watchPhaseOf(item, now);
          const composed = composeSnapshot(existing, item.staged, {
            url: item.url,
            service,
            serviceTitle: serviceTitle(service, localDir),
            watching: phase,
            pinned: item.pinned,
            checkedAt: item.staged.at,
            status: "ok",
          });
          item.lastStatus = "ok";
          delete item.lastError;
          delete item.loginCommand;
          delete item.movedTo;
          delete item.stagedStatus;
          item.lastDiff = composed.diff ?? undefined;
          item.lastVersion = composed.version;
          local.saveItem(item);
          receipts.push(item.staged.receipt);
          prepared.set(item.id, {
            kind: "snapshot",
            item,
            content: composed.content,
            stagedReceipt: item.staged.receipt,
          });
          upstream.push({ id: item.id, version: `staged:${item.staged.receipt}` });
          continue;
        }

        // 1b. Apply any staged status update (e.g. expired login or no-access detected by keep.ts).
        if (item.stagedStatus) {
          receipts.push(item.stagedStatus.receipt);
          if (item.stagedStatus.status === "login-expired" && item.stagedStatus.error) {
            loginFailure ??= {
              message: item.stagedStatus.error,
              hint: item.stagedStatus.loginCommand,
            };
          }
          if (existing) {
            const content = composeStatusOnly(existing, {
              checkedAt: item.stagedStatus.at,
              watching: watchPhaseOf(item, now),
              pinned: item.pinned,
              status: item.stagedStatus.status,
              error: item.stagedStatus.error,
              loginCommand: item.stagedStatus.loginCommand,
              movedTo: item.stagedStatus.movedTo,
            });
            prepared.set(item.id, {
              kind: "status",
              item,
              content,
              stagedReceipt: item.stagedStatus.receipt,
            });
            upstream.push({ id: item.id, version: `status:${item.stagedStatus.receipt}` });
          } else {
            delete item.stagedStatus;
            local.saveItem(item);
          }
          continue;
        }

        // 2. Skip handed-in-only items.
        if (!item.watch) continue;

        // 3. Auto-stop watching after 30 quiet days (updating status once, without fetching).
        const phase = watchPhaseOf(item, now);
        if (phase === "stopped") {
          if (existing && existing.meta.watching !== "stopped") {
            const content = composeStatusOnly(existing, { watching: "stopped" });
            prepared.set(item.id, { kind: "status", item, content });
            upstream.push({
              id: item.id,
              version: `stopped:${hashOf(JSON.stringify(content.meta))}`,
            });
          }
          continue;
        }

        // 4. Respect active (4h) and cooling (24h) intervals.
        if (!isDueForBackgroundCheck(item, now)) continue;

        let matched;
        try {
          matched = matchRule(item.url, rules);
        } catch (error) {
          item.lastStatus = "error";
          item.lastError = (error as Error).message;
          item.lastChecked = now;
          local.saveItem(item);
          continue;
        }

        const outcome = await fetchMatched(matched, {
          contextDir,
          etag: item.etag,
          lastModified: item.lastModified,
          signal,
        });
        signal.throwIfAborted();
        item.lastChecked = now;

        if (outcome.status === "not-modified") {
          const hadError = item.lastStatus !== "ok";
          item.lastStatus = "ok";
          delete item.lastError;
          delete item.loginCommand;
          delete item.movedTo;
          local.saveItem(item);
          if (
            existing &&
            (hadError ||
              (existing.meta.status !== "ok" && existing.meta.status !== "changed") ||
              existing.meta.watching !== phase)
          ) {
            const content = composeStatusOnly(existing, {
              checkedAt: nowIso,
              watching: phase,
              pinned: item.pinned,
              status: "ok",
            });
            prepared.set(item.id, { kind: "status", item, content });
            upstream.push({ id: item.id, version: `ok:${hashOf(nowIso)}` });
          }
          continue;
        }

        if (outcome.status === "ok") {
          item.etag = outcome.etag ?? item.etag;
          item.lastModified = outcome.lastModified ?? item.lastModified;
          item.lastStatus = "ok";
          delete item.lastError;
          delete item.loginCommand;
          delete item.movedTo;
          const composed = composeSnapshot(
            existing,
            {
              at: nowIso,
              title: outcome.title,
              body: outcome.body,
              comments: outcome.comments,
              origin: "fetched",
              notes: outcome.notes,
            },
            {
              url: item.url,
              service,
              serviceTitle: serviceTitle(service, localDir),
              watching: phase,
              pinned: item.pinned,
              checkedAt: nowIso,
              status: "ok",
            },
          );
          item.lastDiff = composed.diff ?? undefined;
          item.lastVersion = composed.version;
          local.saveItem(item);
          prepared.set(item.id, { kind: "snapshot", item, content: composed.content });
          upstream.push({
            id: item.id,
            version: `v:${composed.version.hash}:${phase}:${composed.changed}`,
          });
          continue;
        }

        if (outcome.status === "gone") {
          item.lastStatus = "gone";
          item.lastError = outcome.message;
          local.saveItem(item);
          deleted.push(item.id);
          continue;
        }

        if (outcome.status === "login-expired") {
          item.lastStatus = "login-expired";
          item.lastError = outcome.message;
          item.loginCommand = outcome.loginCommand;
          local.saveItem(item);
          loginFailure ??= { message: outcome.message, hint: outcome.loginCommand };
          if (existing) {
            const content = composeStatusOnly(existing, {
              checkedAt: nowIso,
              watching: phase,
              pinned: item.pinned,
              status: "login-expired",
              error: outcome.message,
              loginCommand: outcome.loginCommand,
            });
            prepared.set(item.id, { kind: "status", item, content });
            upstream.push({ id: item.id, version: `err:${hashOf(outcome.message + nowIso)}` });
          }
          continue;
        }

        // no-access, moved, unavailable, error: keep last good text intact and surface plain reason.
        item.lastStatus = outcome.status;
        item.lastError = outcome.message;
        item.movedTo = outcome.status === "moved" ? outcome.movedTo : undefined;
        local.saveItem(item);
        if (existing) {
          const content = composeStatusOnly(existing, {
            checkedAt: nowIso,
            watching: phase,
            pinned: item.pinned,
            status: outcome.status,
            error: outcome.message,
            movedTo: item.movedTo,
          });
          prepared.set(item.id, { kind: "status", item, content });
          upstream.push({ id: item.id, version: `err:${hashOf(outcome.message + nowIso)}` });
        }
      }

      pendingByService.set(service, prepared);

      // If login expired and no items needed a metadata update first, surface Unavailable right away.
      if (loginFailure && upstream.length === 0) {
        throw new Unavailable(loginFailure.message, loginFailure.hint);
      }

      const nextCursor =
        receipts.length > 0
          ? `committed:${receipts.join(",")}`
          : loginFailure
            ? `login-error:${JSON.stringify(loginFailure)}`
            : undefined;
      return {
        items: upstream,
        ...(deleted.length > 0 && { deleted }),
        ...(nextCursor && { cursor: nextCursor, more: true }),
      };
    },

    async fetch({ params, id }) {
      const service = typeof params.service === "string" ? params.service.trim() : "";
      const action = pendingByService.get(service)?.get(id);
      if (!action) return null;
      return action.content;
    },
  });

  // Incremental processor: tracks activity citations and offers keeping URLs named in a 2nd conversation.
  ctx.processor({
    id: "offers",
    title: "Watch repeated links and citations",
    watches: ["agent-session", "note", "todo"],

    async run({ changed, signal }) {
      const localDir = await ctx.localDir();
      const local = new LocalStore(localDir);
      const rules = allRules(localDir);
      let sawLocalSession = false;
      let preferChinese = false;

      for (const entry of changed) {
        signal.throwIfAborted();
        if (entry.deleted) {
          if (entry.type.startsWith("agent-session")) local.removeSessionMentions(entry.uri);
          continue;
        }
        const full = await ctx.resources.read(entry.uri);
        if (!full) continue;

        // 1. Update activity timestamp (`lastUsed`) for any kept item cited by URL or sowuu:// link.
        for (const url of urlsInText(full.body)) {
          local.touchUsed(url, full.updated);
        }
        for (const match of full.body.matchAll(
          /sowuu:\/\/personal\/kept\/([a-z0-9-]+\/[a-z0-9-]+)/g,
        )) {
          const item = local.getById(match[1]!);
          if (item && item.lastUsed < full.updated) {
            item.lastUsed = full.updated;
            local.saveItem(item);
          }
        }

        // 2. Track URLs from the person's own messages in agent-session resources.
        if (full.type.startsWith("agent-session")) {
          // Only the device where this conversation took place emits offers, avoiding two-device races
          // while every device still indexes mentions so cross-device repeats are caught.
          if (!full.meta.device || full.meta.device === ctx.device.slug) {
            sawLocalSession = true;
            if (/[\p{Script=Han}]/u.test(full.body)) preferChinese = true;
          }
          local.removeSessionMentions(full.uri);
          for (const url of urlsInUserMessages(full.body)) {
            try {
              const matched = matchRule(url, rules);
              local.recordMention(matched.url, matched.rule.service, full.uri, full.updated);
            } catch {
              // Skip Google Workspace or unmatched URLs.
            }
          }
        }
      }

      if (!sawLocalSession) return [];

      // Exclude URLs already kept anywhere (including from other devices).
      const existingKeptKeys = new Set<string>();
      for (const kept of await ctx.resources.list("kept")) {
        if (typeof kept.meta.url === "string") {
          try {
            existingKeptKeys.add(urlKey(kept.meta.url));
          } catch {
            existingKeptKeys.add(kept.meta.url);
          }
        }
      }

      const outputs: ProcessorOutput[] = [];
      const repeated = local.repeatedUnkeptByService();
      for (const [service, rawList] of repeated) {
        signal.throwIfAborted();
        const unkept = rawList.filter((e) => !existingKeptKeys.has(urlKey(e.url)));
        if (unkept.length === 0) continue;
        if (local.isDeclined(service)) continue;

        const existingOffer = await ctx.resources.read(`sowuu://personal/kept/offers/${service}`);
        if (existingOffer?.meta.status === "declined") {
          local.decline(service);
          continue;
        }
        const prevUrls = listFromMeta(existingOffer?.meta.urls);
        const nextUrls = unkept.map((u) => u.url);
        if (
          existingOffer?.meta.status === "open" &&
          prevUrls.length === nextUrls.length &&
          prevUrls.every((u, i) => u === nextUrls[i])
        ) {
          continue;
        }

        const rule = rules.find((r) => r.service === service);
        const program = rule && rule.kind === "command" ? rule.program : null;
        const name = serviceTitle(service, localDir);
        const zhName = service === "feishu" ? "飞书" : name;
        const title = preferChinese
          ? service === "web"
            ? "留存你反复提到的网页？"
            : `留存你反复提到的 ${zhName} 链接？`
          : service === "web"
            ? "Keep web pages you named again?"
            : `Keep ${name} links you named again?`;

        outputs.push({
          path: `kept/offers/${service}`,
          title,
          meta: {
            status: "open",
            service,
            serviceTitle: name,
            ...(program && { program }),
            device: ctx.device.name,
            urls: nextUrls,
            counts: unkept.map((u) => u.sessions),
          },
          body: buildOfferBody(name, program, ctx.device.name, unkept),
        });
      }
      return outputs;
    },
  });

  // Collector action: accept an offer on Overview (approves service on this device and starts keeping).
  ctx.action("kept/offers", "keep", {
    title: "Keep these",
    description: "Save readable copies and check them while they are in use",
    when: { status: ["open"] },
    async run({ resource }): Promise<ActionResult> {
      const service = typeof resource.meta.service === "string" ? resource.meta.service : "";
      if (!service) throw new Error("This offer has no service name.");
      const localDir = await ctx.localDir();
      const local = new LocalStore(localDir);
      const rules = allRules(localDir);
      const rule = rules.find((r) => r.service === service);
      if (!rule) throw new Unavailable(`No rule for "${service}" on ${ctx.device.name}.`);
      if (rule.kind === "command") {
        const resolved = resolveProgram(rule.program);
        if (!resolved) {
          throw new Unavailable(
            `${rule.program} is not installed on ${ctx.device.name}. Accept this on the device where ${rule.program} is logged in.`,
          );
        }
        local.approve(service, rule.program);
      }

      const urls = listFromMeta(resource.meta.urls);
      const now = Date.now();
      for (const rawUrl of urls) {
        const matched = matchRule(rawUrl, rules);
        const id = itemIdFor(service, matched.url, (text) => ctx.safeId(text));
        if (!local.getById(id)) {
          local.saveItem({
            id,
            url: matched.url,
            service,
            ruleId: matched.rule.id,
            watch: true,
            pinned: false,
            keptAt: now,
            lastChecked: 0,
            lastUsed: now,
            lastStatus: "ok",
          });
        }
      }

      const { sub } = await ensureServiceSubscription(service);
      if (sub.here) {
        void runSubscriptionNow(sub.id).catch(() => {});
      }
      return {
        delete: true,
        message: `Keeping ${urls.length} ${urls.length === 1 ? "link" : "links"} from ${serviceTitle(service, localDir)}.`,
      };
    },
  });

  // Collector action: check a single kept resource right now on this device.
  ctx.action("kept", "checkNow", {
    title: "Check now",
    description: "Fetch the latest version now on this device",
    when: {
      status: ["ok", "changed", "login-expired", "no-access", "moved", "error", "unavailable"],
    },
    async run({ resource }): Promise<ActionResult> {
      const url = typeof resource.meta.url === "string" ? resource.meta.url : "";
      if (!url) throw new Error("This page has no web address.");
      const localDir = await ctx.localDir();
      const local = new LocalStore(localDir);
      const rules = allRules(localDir);
      const matched = matchRule(url, rules);
      const { service } = matched.rule;
      if (service !== "web" && !local.isApproved(service)) {
        throw new Unavailable(
          `Checking ${serviceTitle(service, localDir)} is not set up on ${ctx.device.name}.`,
        );
      }

      const contextDir = dirname(dirname(dirname(dirname(resource.dir))));
      const id = itemIdFor(service, matched.url, (text) => ctx.safeId(text));
      const existing = local.getById(id);
      const now = Date.now();
      const nowIso = new Date(now).toISOString();

      const outcome = await fetchMatched(matched, {
        contextDir,
        etag: existing?.etag,
        lastModified: existing?.lastModified,
      });

      if (outcome.status === "not-modified") {
        if (existing) {
          existing.lastChecked = now;
          existing.lastUsed = now;
          existing.lastStatus = "ok";
          delete existing.lastError;
          delete existing.loginCommand;
          delete existing.movedTo;
          local.saveItem(existing);
        }
        const okContent = composeStatusOnly(resource, {
          checkedAt: nowIso,
          status: "ok",
        });
        return {
          set: okContent.meta,
          message: "No changes since the last check.",
        };
      }

      if (outcome.status === "ok") {
        const watch = existing?.watch ?? true;
        const pinned = existing?.pinned ?? resource.meta.watching === "pinned";
        const phase = watchPhaseOf({ watch, pinned, lastUsed: now }, now);
        const composed = composeSnapshot(
          resource,
          {
            at: nowIso,
            title: outcome.title,
            body: outcome.body,
            comments: outcome.comments,
            origin: "fetched",
            notes: outcome.notes,
          },
          {
            url: matched.url,
            service,
            watching: phase,
            pinned,
            checkedAt: nowIso,
            status: "ok",
          },
        );
        local.saveItem({
          id,
          url: matched.url,
          service,
          ruleId: matched.rule.id,
          watch,
          pinned,
          keptAt: existing?.keptAt ?? now,
          lastChecked: now,
          lastUsed: now,
          etag: outcome.etag ?? existing?.etag,
          lastModified: outcome.lastModified ?? existing?.lastModified,
          lastStatus: "ok",
          lastDiff: composed.diff ?? undefined,
          lastVersion: composed.version,
        });
        const msg =
          composed.changed === "changed"
            ? "Updated with changed passages."
            : composed.changed === "small"
              ? "Updated with small edits only."
              : "No changes since the last check.";
        return {
          title: composed.content.title,
          set: composed.content.meta,
          body: composed.content.body,
          files: composed.content.files,
          message: msg,
        };
      }

      if (outcome.status === "unavailable") {
        throw new Unavailable(outcome.message);
      }

      if (existing) {
        existing.lastChecked = now;
        existing.lastStatus = outcome.status;
        existing.lastError = outcome.message;
        existing.loginCommand =
          outcome.status === "login-expired" ? outcome.loginCommand : undefined;
        existing.movedTo = outcome.status === "moved" ? outcome.movedTo : undefined;
        local.saveItem(existing);
      }
      const errContent = composeStatusOnly(resource, {
        checkedAt: nowIso,
        status: outcome.status,
        error: outcome.message,
        loginCommand: outcome.status === "login-expired" ? outcome.loginCommand : undefined,
        movedTo: outcome.status === "moved" ? outcome.movedTo : undefined,
      });
      return {
        set: errContent.meta,
        message: outcome.message,
      };
    },
  });
});
