import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { app } from "electron";
import { z } from "zod";
import type { Preferences } from "../bridge.ts";

const FILE = join(app.getPath("userData"), "preferences.json");
const DEFAULTS: Preferences = { language: "system", appearance: "system", scale: 1 };
/** Steps of the size, as in the settings. */
const SCALES = [0.9, 1, 1.1, 1.25];

/** A part that is damaged, or that an older version does not know, is as if it was never chosen. */
const schema: z.ZodType<Preferences> = z.object({
  language: z.enum(["system", "en", "zh-CN"]).catch(DEFAULTS.language),
  appearance: z.enum(["system", "light", "dark"]).catch(DEFAULTS.appearance),
  scale: z.number().min(0.5).max(2).catch(DEFAULTS.scale),
});

function load(): Preferences {
  try {
    return schema.parse(JSON.parse(readFileSync(FILE, "utf8")));
  } catch {
    return DEFAULTS;
  }
}

// A picture for the author of an extension shows what the author asked for.
let current = process.env.SOWUU_SHOT ? DEFAULTS : load();
const given = app.commandLine.getSwitchValue("lang");
// For what Chromium itself says, such as why a field is not valid. It can only change at the start, and
// not on Linux, where Chromium follows the system.
if (current.language !== "system") app.commandLine.appendSwitch("lang", current.language);

export const preferences = (): Preferences => current;

export function setPreferences(change: Partial<Preferences>): void {
  current = schema.parse({ ...current, ...change });
  writeFileSync(FILE, JSON.stringify(current));
}

/** The language in effect. The one of the system also has a region, which decides about dates. */
export function locale(): string {
  const system = given || (app.getPreferredSystemLanguages()[0] ?? "en");
  const { language } = current;
  const isSame = language.split("-")[0] === system.split("-")[0];
  return language === "system" || isSame ? system : language;
}

/** `0` for the normal size. */
export function nextScale(step: -1 | 0 | 1): number {
  if (step === 0) return DEFAULTS.scale;
  const [bigger, smaller] = [
    SCALES.find((scale) => scale > current.scale),
    SCALES.findLast((scale) => scale < current.scale),
  ];
  return (step > 0 ? bigger : smaller) ?? current.scale;
}
