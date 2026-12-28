import type { Json, Setting, Values } from "@sowuu/sdk";
import { z } from "zod";
import { sameJson } from "../document.ts";
import { Settings } from "../settings.ts";
import type { Store } from "../store.ts";
import { check, checkChange } from "./fields.ts";

export type SettingFields = Record<string, Setting>;

/**
 * What the user chose in the settings of extensions, by the ID of the extension. Only what differs from
 * a default is stored, so that a better default of a later version takes effect.
 *
 * The synced part is not in the row of the extension, because a device with an older Sowuu would drop
 * it from there. As a row of its own, each setting also merges by itself.
 */
export class Choices {
  readonly #store: Store;
  readonly #synced: Settings<Values>;

  constructor(store: Store) {
    this.#store = store;
    this.#synced = new Settings(store, "extension-settings", z.record(z.string(), z.json()));
  }

  owns(path: string): boolean {
    return this.#synced.owns(path);
  }

  /** Everything stored for an extension. It changes whenever one of its settings does. */
  stored(id: string): { synced: Values; here: Values } {
    return {
      synced: this.#synced.get(id) ?? {},
      here: this.#store.db.kv<Values>(keyOf(id)) ?? {},
    };
  }

  /** The value of each setting that has one. */
  values(id: string, fields: SettingFields): Values {
    const { synced, here } = this.stored(id);
    return Object.fromEntries(
      Object.entries(fields).flatMap(([name, field]) => {
        const value = valueOf(name, field, field.perDevice ? here : synced);
        return value === undefined ? [] : [[name, value]];
      }),
    );
  }

  /**
   * Only the named settings change. Another device can have a version of the extension with other
   * settings or options, so whatever else is stored stays, even if it means nothing here.
   */
  set(id: string, fields: SettingFields, change: Values): void {
    const { synced, here } = this.stored(id);
    const next = { synced: { ...synced }, here: { ...here } };
    for (const [name, value] of Object.entries(checkChange(fields, change))) {
      const field = fields[name] as Setting;
      const row = field.perDevice ? next.here : next.synced;
      if (value === null || sameJson(value, field.default)) delete row[name];
      else row[name] = value;
    }
    if (!sameJson(next.here, here)) this.#store.db.setKv(keyOf(id), next.here);
    if (!sameJson(next.synced, synced)) this.#synced.set(id, next.synced);
  }
}

const keyOf = (id: string) => `extensionSettings:${id}`;

/** A choice that a later version of the extension does not allow any more counts as none. */
function valueOf(name: string, field: Setting, row: Values): Json | undefined {
  const value = Object.hasOwn(row, name) ? row[name] : undefined;
  if (value === undefined || value === null) return field.default;
  try {
    return check(name, field, value);
  } catch {
    return field.default;
  }
}
