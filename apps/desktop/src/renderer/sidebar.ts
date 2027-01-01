export interface RawGroup {
  path: string;
  count: number;
  collected: number;
}

export interface SidebarDevice {
  id: string;
  name: string | null;
  slug: string | null;
}

export interface SidebarSubscription {
  id: string;
  source: string;
  title: string;
  params: Record<string, unknown>;
  values: string[];
}

export interface SidebarType {
  id: string;
  title: string;
}

export interface SidebarGroup {
  prefix: string;
  type: string;
  count: number;
  children: { prefix: string; label: string; count: number }[];
}

const SUBSCRIPTION_ID = /^[a-z0-9]{8}$/;
const DEVICE_SUFFIX = /^(.+)-([a-z0-9]{4})$/;

interface ResolvedChild {
  prefix: string;
  count: number;
  parts: (string | { base: string; device: string | null })[];
}

/**
 * Turns raw folder paths from `groups()` into readable sidebar groups: subscription IDs take their
 * title (or drop out when removed), device suffixes and slugs take the device name, and shared
 * leading or trailing segments across siblings are stripped.
 */
export function sidebarGroups(
  groups: RawGroup[],
  devices: SidebarDevice[],
  subscriptions: SidebarSubscription[],
  types: SidebarType[],
  translate: (text: string) => string,
): SidebarGroup[] {
  const subById = new Map(subscriptions.map((s) => [s.id, s]));
  const subBySource = new Map(subscriptions.map((s) => [s.source, s]));
  const deviceBySlug = new Map(devices.flatMap((d) => (d.slug ? [[d.slug, d]] : [])));
  const deviceByPrefix = new Map(devices.map((d) => [d.id.slice(0, 4), d]));
  const typeById = new Map(types.map((t) => [t.id, t]));
  const knownSourceNames = new Set(
    subscriptions.flatMap((s) =>
      typeof s.params.name === "string" && s.params.name ? [s.params.name] : [],
    ),
  );

  const rawByTop = new Map<
    string,
    { prefix: string; type: string; count: number; children: ResolvedChild[] }
  >();

  const resolveSegment = (
    type: string,
    segment: string,
    collected: number,
  ): string | { base: string; device: string | null } | null => {
    const sub = subById.get(segment);
    if (sub) {
      const title = sub.values.find((v) => !/^\d\d:\d\d$/.test(v)) ?? sub.values[0];
      return title || null;
    }
    const subtype = typeById.get(`${type}/${segment}`);
    if (subtype) return translate(subtype.title);
    const bySource = subBySource.get(segment);
    if (bySource) return translate(bySource.title);
    const bySlug = deviceBySlug.get(segment);
    if (bySlug?.name) return bySlug.name;
    if (collected > 0) {
      const suffixed = DEVICE_SUFFIX.exec(segment);
      if (suffixed) {
        const [, base = "", id4 = ""] = suffixed;
        const dev = deviceByPrefix.get(id4);
        if (dev?.name && dev.slug === base) return dev.name;
        if (dev || knownSourceNames.has(base)) return { base, device: dev?.name ?? null };
      }
      if (SUBSCRIPTION_ID.test(segment)) return null;
    }
    return segment;
  };

  for (const { path, count, collected } of groups) {
    const [space, type, ...rest] = path.split("/") as [string, string, ...string[]];
    const prefix = `${space}/${type}`;
    let group = rawByTop.get(prefix);
    if (!group) {
      group = { prefix, type, count: 0, children: [] };
      rawByTop.set(prefix, group);
    }
    group.count += count;
    if (rest.length === 0) continue;
    const parts: ResolvedChild["parts"] = [];
    let drop = false;
    for (const seg of rest) {
      const resolved = resolveSegment(type, seg, collected);
      if (resolved === null) {
        drop = true;
        break;
      }
      parts.push(resolved);
    }
    if (!drop) group.children.push({ prefix: path, count, parts });
  }

  return [...rawByTop.values()].map(({ prefix, type, count, children }) => {
    const baseCounts = new Map<string, number>();
    for (const child of children) {
      for (const part of child.parts) {
        if (typeof part !== "string")
          baseCounts.set(part.base, (baseCounts.get(part.base) ?? 0) + 1);
      }
    }
    const entries = children.map((child) => ({
      prefix: child.prefix,
      count: child.count,
      parts: child.parts.map((part) => {
        if (typeof part === "string") return part;
        return (baseCounts.get(part.base) ?? 0) > 1 && part.device
          ? `${part.base} · ${part.device}`
          : part.base;
      }),
    }));

    // What all siblings share says nothing: strip a shared leading or trailing segment.
    if (entries.length >= 2) {
      while (
        entries.every((e) => e.parts.length >= 2) &&
        entries.every((e) => e.parts[0] === entries[0]!.parts[0])
      ) {
        for (const e of entries) e.parts.shift();
      }
      while (
        entries.every((e) => e.parts.length >= 2) &&
        entries.every((e) => e.parts.at(-1) === entries[0]!.parts.at(-1))
      ) {
        for (const e of entries) e.parts.pop();
      }
    }

    return {
      prefix,
      type,
      count,
      children: entries.map(({ prefix, count, parts }) => ({
        prefix,
        count,
        label: parts.join(" / "),
      })),
    };
  });
}
