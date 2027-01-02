import type { Values } from "@sowuu/sdk";
import type { ViewerDefinition } from "@sowuu/sdk/ui";
import { live } from "./core.svelte.ts";

type Named = NonNullable<ViewerDefinition["source"]>;

/** What is known about the source that a viewer names, for the offer to turn it on and for the viewer itself. */
export function sourceState(
  of: () => { extension: string; offer: Named | undefined; meta: Values },
) {
  const status = live("status");
  const sources = live("sources");
  const subscriptions = live("listSubscriptions");
  const { extension, offer, meta } = $derived(of());
  const source = $derived(
    sources.data?.find((s) => s.extension === extension && s.id === offer?.id),
  );
  const fields = $derived(Object.entries(source?.params ?? {}));
  const needsInput = $derived(
    fields.some(([, field]) => field.required && (field.default == null || field.default === "")),
  );
  const subscription = $derived(
    subscriptions.data?.find(
      (s) =>
        s.extension === extension &&
        s.source === offer?.id &&
        fields.every(
          ([key, field]) =>
            field.perDevice || JSON.stringify(s.params[key]) === JSON.stringify(field.default),
        ),
    ),
  );
  const slug = $derived(offer?.device ? meta[offer.device] : undefined);
  const device = $derived(
    status.data?.devices.find((d) => (offer?.device ? d.slug === slug : d.here)),
  );
  const collector = $derived(subscription?.collectors.find((c) => c.id === device?.id));
  const isPaused = $derived(subscription?.enabled === false);
  const isKnown = $derived(Boolean(status.data && sources.data && subscriptions.data));
  const state = $derived({
    status: status.data,
    hasFailed: status.failed || sources.failed || subscriptions.failed,
    isKnown,
    source,
    needsInput,
    subscription,
    device,
    name: device?.name ?? (typeof slug === "string" ? slug : ""),
    collector,
    isPaused,
    /** Whether it is turned on. It can still wait for its device. Undefined until that is known. */
    runs:
      offer && isKnown
        ? Boolean(collector) && !isPaused && !status.data?.automaticPause
        : undefined,
  });
  return () => state;
}
