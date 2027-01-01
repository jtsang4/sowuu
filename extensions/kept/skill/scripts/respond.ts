import { defineScript } from "@sowuu/sdk/script";
import { itemIdFor } from "../../src/collector.ts";
import { resolveProgram } from "../../src/fetch.ts";
import { allRules, matchRule, serviceTitle } from "../../src/rules.ts";
import { ensureServiceSubscription, runSubscriptionNow } from "../../src/sowuu.ts";
import { LocalStore } from "../../src/state.ts";

export default defineScript({
  description: "Accept or decline an offer to keep links repeated across conversations.",
  input: {
    offer: {
      type: "resource",
      of: "kept/offers",
      required: true,
      description: "Path of the offer resource, e.g. personal/kept/offers/feishu",
    },
    keep: {
      type: "boolean",
      description: "Approve this service on this device and keep the offered links",
    },
    decline: {
      type: "boolean",
      description: "Decline and remember not to ask about this service again",
    },
  },

  async run(call) {
    const { input, device } = call;
    if (Boolean(input.keep) === Boolean(input.decline)) {
      throw new Error("Pass either --keep or --decline.");
    }
    const resource = await call.resources.read(input.offer);
    if (!resource) throw new Error("Offer not found.");
    const service = typeof resource.meta.service === "string" ? resource.meta.service : "";
    if (!service) throw new Error("This offer has no service name.");

    const localDir = await call.localDir();
    const local = new LocalStore(localDir);

    if (input.decline) {
      local.decline(service);
      return call.resources.update(resource.uri, {
        when: { status: ["open"] },
        run: () => ({
          set: { status: "declined", declinedAt: new Date().toISOString() },
          message: "Will not ask about this service again.",
        }),
      });
    }

    const rules = allRules(localDir);
    const rule = rules.find((r) => r.service === service);
    if (!rule) throw new Error(`No rule for "${service}" on ${device.name}.`);
    if (rule.kind === "command") {
      if (!resolveProgram(rule.program)) {
        throw new Error(
          `${rule.program} is not installed on ${device.name}. Run this on the device where ${rule.program} is logged in.`,
        );
      }
      local.approve(service, rule.program);
    }

    const urls = Array.isArray(resource.meta.urls)
      ? resource.meta.urls.filter((v): v is string => typeof v === "string")
      : [];
    const now = Date.now();
    for (const rawUrl of urls) {
      const matched = matchRule(rawUrl, rules);
      const id = itemIdFor(service, matched.url, (text) => call.safeId(text));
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
    if (sub.here) await runSubscriptionNow(sub.id);

    return call.resources.update(resource.uri, {
      when: { status: ["open"] },
      run: () => ({
        delete: true,
        message: `Keeping ${urls.length} ${urls.length === 1 ? "link" : "links"} from ${serviceTitle(service, localDir)}.`,
      }),
    });
  },
});
