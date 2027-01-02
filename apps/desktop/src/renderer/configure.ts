import type { ExtensionInfo } from "@sowuu/core/extensions/manager";
import type { Fields, Values } from "@sowuu/sdk";
import { call } from "./core.svelte.ts";

export const hasSettings = ({ permissions, settings }: ExtensionInfo): boolean =>
  Boolean(permissions.secrets?.length) || Object.keys(settings.fields).length > 0;

/** Whether an extension still lacks something that only the user can enter. */
export async function isIncomplete(extension: ExtensionInfo): Promise<boolean> {
  const { id, permissions, settings } = extension;
  const isUnset = ([name, field]: [string, Fields[string]]) =>
    field.required && settings.values[name] === undefined;
  if (Object.entries(settings.fields).some(isUnset)) return true;
  const names = permissions.secrets ?? [];
  if (names.length === 0) return false;
  const present = await call("listSecrets", { extension: id });
  return names.some((name) => !present.includes(name));
}

/** Only what the user changed, so that a change from another device in the meantime stays. */
export function changed(fields: Fields, before: Values, after: Values): Values {
  return Object.fromEntries(
    Object.entries(after).filter(([name, value]) => {
      const old = before[name] ?? fields[name]?.default ?? null;
      return JSON.stringify(value) !== JSON.stringify(old);
    }),
  );
}
