import type { KnownDevice } from "@sowuu/core/core";
import type { Fields, Setting, Values } from "@sowuu/sdk";
import { changed } from "./configure.ts";

/** One form for the parameters of a source: those of all devices once, and the others for each device. */
export class DeviceFields {
  readonly fields: Record<string, Setting> = {};
  /** Whether some of them are only for one of several devices. */
  readonly isMixed: boolean;
  /** Names of those whose Sowuu is too old for values of their own. */
  readonly outdated: string[];
  readonly #places: Record<string, { name: string; device: string | null }> = {};

  constructor(
    params: Record<string, Setting>,
    all: KnownDevice[],
    /** In the language of the user. */
    say: (text: string) => string,
  ) {
    const devices = all.filter(({ slug }) => slug !== null);
    const isOwn = Object.values(params).some((field) => field.perDevice);
    this.outdated = all.flatMap((d) =>
      isOwn && d.slug === null && d.name !== null ? [d.name] : [],
    );
    this.isMixed = all.length > 1 && isOwn;
    for (const [name, field] of Object.entries(params)) {
      if (field.hidden) continue;
      if (!field.perDevice) {
        this.#add(name, field, { name, device: null });
        continue;
      }
      const { perDevice: _, description, ...rest } = field;
      for (const [i, { id, name: device, here }] of devices.entries()) {
        const label = say(field.label ?? name);
        const one: Setting = {
          ...rest,
          label: all.length > 1 ? `${label} · ${device}` : label,
          // The user may not know yet what is right on another device.
          required: rest.required && here,
          // Once is enough.
          ...(i === devices.length - 1 && description && { description }),
        };
        this.#add(`${name} ${id}`, one, { name, device: id });
      }
    }
  }

  #add(key: string, field: Setting, place: { name: string; device: string | null }): void {
    this.fields[key] = field;
    this.#places[key] = place;
  }

  /** The values to begin with. */
  initial(shared: Values, own: Record<string, Values>): Values {
    return Object.fromEntries(
      Object.entries(this.#places).flatMap(([key, { name, device }]) => {
        const value = (device === null ? shared : own[device])?.[name];
        return value === undefined ? [] : [[key, value]];
      }),
    );
  }

  /** What the user changed, sorted by where it applies. */
  changes(before: Values, after: Values): { params: Values; deviceParams: Record<string, Values> } {
    const result = { params: {} as Values, deviceParams: {} as Record<string, Values> };
    for (const [key, value] of Object.entries(changed(this.fields as Fields, before, after))) {
      const place = this.#places[key];
      if (!place) continue;
      const { name, device } = place;
      const target = device === null ? result.params : (result.deviceParams[device] ??= {});
      target[name] = value;
    }
    return result;
  }
}
