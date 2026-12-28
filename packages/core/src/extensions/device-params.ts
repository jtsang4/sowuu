import type { Fields, Setting, Values } from "@sowuu/sdk";
import { z } from "zod";
import { sameJson } from "../document.ts";
import { Settings } from "../settings.ts";
import type { Store } from "../store.ts";
import { check, checkChange } from "./fields.ts";

export type SourceFields = Record<string, Setting>;

/** An object for each value, because a field that is `null` itself would not be written. */
const rowSchema = z.record(z.string(), z.object({ value: z.json() }));
type Row = z.infer<typeof rowSchema>;

const valuesOf = (row: Row): Values =>
  Object.fromEntries(Object.entries(row).map(([name, { value }]) => [name, value]));

/**
 * Parameters of a subscription that each device has for itself, such as a directory. They sync, so
 * that every device can show and change them.
 *
 * They are not in the row of the subscription, because a device with an older Sowuu would drop them
 * from there. Each device has a row of its own, so that what two devices set at once does not collide.
 */
export class DeviceParams {
  readonly #settings: Settings<Row>;

  constructor(store: Store) {
    this.#settings = new Settings(store, "subscription-device", rowSchema);
  }

  owns(path: string): boolean {
    return this.#settings.owns(path);
  }

  /** `owner` is what the values belong to. */
  get(owner: string, device: string): Values {
    return valuesOf(this.#settings.get(`${owner}/${device}`) ?? {});
  }

  /**
   * `null` stands for the default. It is stored, because the row of the subscription can have a value
   * from the time when all devices shared it.
   */
  set(owner: string, device: string, change: Values): void {
    const present = this.get(owner, device);
    const next = { ...present, ...change };
    if (sameJson(next, present)) return;
    const row = Object.entries(next).map(([name, value]) => [name, { value }]);
    this.#settings.set(`${owner}/${device}`, Object.fromEntries(row) as Row);
  }

  /** Forgets all of an owner, or all of a device. */
  forget({ owner, device }: { owner?: string; device?: string }): void {
    for (const key of this.#settings.all().keys()) {
      const at = key.lastIndexOf("/");
      if (key.slice(0, at) === owner || key.slice(at + 1) === device) this.#settings.delete(key);
    }
  }
}

const isPerDevice = (fields: SourceFields, name: string): boolean =>
  Object.hasOwn(fields, name) && fields[name]?.perDevice === true;

/** Values that count for every device, and those that are right on one device only. */
export function split(fields: SourceFields, values: Values): { shared: Values; own: Values } {
  const [shared, own]: [Values, Values] = [{}, {}];
  for (const [name, value] of Object.entries(values)) {
    (isPerDevice(fields, name) ? own : shared)[name] = value;
  }
  return { shared, own };
}

/** The fields whose values count for every device. */
export const sharedFields = (fields: SourceFields): Fields =>
  Object.fromEntries(Object.entries(fields).filter(([, field]) => !field.perDevice));

/** Checks single values of one device. `null` goes back to the default. */
export function checkOwn(fields: SourceFields, change: Values): Values {
  const shared = Object.keys(change).find((name) => fields[name] && !isPerDevice(fields, name));
  if (shared) throw new Error(`"${shared}" is the same on all devices`);
  const checked = Object.entries(checkChange(fields, change));
  // Then a better default of a later version takes effect.
  return Object.fromEntries(
    checked.map(([name, v]) => [name, sameJson(v, fields[name]?.default) ? null : v]),
  );
}

/** What applies on one device. `present` are its values, and `before` those from when all had the same. */
export function ownValues(fields: SourceFields, present: Values, before: Values): Values {
  return Object.fromEntries(
    Object.entries(fields).flatMap(([name, field]) => {
      if (!field.perDevice) return [];
      const given = Object.hasOwn(present, name) ? present[name] : before[name];
      let value = given ?? field.default;
      try {
        if (given !== undefined && given !== null) value = check(name, field, given);
      } catch {
        // Another version of the extension allowed it.
        value = field.default;
      }
      return value === undefined || value === null ? [] : [[name, value]];
    }),
  );
}
