import type { Client } from "@sowuu/core/ipc";

type Answer<M extends keyof Client> = Awaited<ReturnType<Client[M]>>;
type Device = Pick<Answer<"status">["devices"][number], "id" | "name" | "slug">;
type Source = Pick<Answer<"listSubscriptions">[number], "id" | "source" | "title" | "values">;

export interface SidebarGroup {
  prefix: string;
  type: string;
  count: number;
  children: { prefix: string; label: string; count: number }[];
}

/** The folders of each kind. What a source named has the names that people know. Their own folders keep theirs. */
export function sidebarGroups(
  groups: Answer<"groups">,
  devices: Device[],
  sources: Source[],
  types: Answer<"knownTypes">,
  t: (text: string) => string,
): SidebarGroup[] {
  const found: Record<string, Omit<SidebarGroup, "children"> & { children: Child[] }> = {};
  for (const { path, count, collected, subscription, title: pageTitle } of groups) {
    const [space, type, ...rest] = path.split("/") as [string, string, ...string[]];
    const prefix = `${space}/${type}`;
    const group = (found[prefix] ??= { prefix, type, count: 0, children: [] });
    group.count += count;
    if (rest.length === 0) continue;
    const named = (name: string): string => {
      const subtype = types.find(({ id }) => id === `${type}/${name}`);
      if (subtype) return t(subtype.title);
      if (!collected) return name;
      const source = sources.find((s) => s.source === name);
      if (source) return t(source.title);
      return devices.find(({ slug }) => slug === name)?.name ?? name;
    };
    let parts = rest.map(named);
    const sub =
      (subscription && sources.find(({ id }) => id === subscription)) ||
      sources.find(({ id }) => id === rest.at(-1));
    // Nobody can tell what was removed from others. It is still in the list of its kind.
    if (subscription && !sub) continue;
    if (sub) {
      const label = sub.values.find((v) => !/^\d\d:\d\d$/.test(v)) ?? sub.values[0] ?? t(sub.title);
      if (!label) continue;
      parts = [...parts.slice(0, -1), label];
    } else if (pageTitle) {
      parts = [...parts.slice(0, -1), pageTitle];
    }
    // Several devices can have a source with the same name, and then the folder ends with a part of their ID.
    const [, base, end] = /^(.+)-([a-z0-9]{4})$/.exec(parts.at(-1)!) ?? [];
    const device = collected && end ? devices.find(({ id }) => id.startsWith(end)) : undefined;
    if (base && device) parts = [...parts.slice(0, -1), base];
    group.children.push({ prefix: path, count, parts, device: device?.name });
  }
  return Object.values(found).map(({ children, ...group }) => {
    const labels = children.map(({ parts }) => parts.join(" / "));
    for (const [i, { parts, device }] of children.entries())
      if (device && labels.filter((label) => label === labels[i]).length > 1)
        parts.push(`${parts.pop()} · ${device}`);
    // What all of them share says nothing: `Claude Code / MacBook` is `MacBook` without Codex, and `Claude Code` with it.
    for (const at of [0, -1]) {
      const shared = children[0]?.parts.at(at);
      while (
        children.length > 1 &&
        children.every(({ parts }) => parts.length > 1 && parts.at(at) === shared)
      )
        for (const { parts } of children) parts.splice(at, 1);
    }
    return {
      ...group,
      children: children.map(({ prefix, count, parts }) => {
        return { prefix, count, label: parts.join(" / ") };
      }),
    };
  });
}

interface Child {
  prefix: string;
  count: number;
  parts: string[];
  device?: string | null;
}
