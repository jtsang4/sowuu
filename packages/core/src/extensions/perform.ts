import type { Action, ActionResult, Resource, Values } from "@sowuu/sdk";
import type { Outcome } from "@sowuu/sdk/script";
import { CHANGED } from "../messages.ts";
import { checkResult } from "./answers.ts";
import { validate } from "./fields.ts";

/** How many others may be faster before it gives up. */
const ATTEMPTS = 25;

export interface Latest {
  resource: Resource;
  /** The server could not be asked whether there is a newer version. */
  isOffline: boolean;
}

export interface ChangeRequest {
  uri: string;
  /** The version that the change was computed from. */
  base: string;
  result: ActionResult;
  actor: string;
  exclusive: boolean;
  isOffline: boolean;
}

/** `outdated` means that somebody was faster and nothing was changed. */
export type Written = "saved" | "tentative" | "outdated";

/** Where the resource is: in the store of this process, or in that of the background process. */
export interface Place {
  /** For an exclusive action, this is the version that the server has. */
  latest(request: { uri: string; exclusive: boolean }): Promise<Latest>;
  change(request: ChangeRequest): Promise<Written>;
}

/**
 * Runs an action, for a button and for a script. The action computes a change from the newest version,
 * and the change is written only if that is still the newest. So nobody overwrites what they have not
 * seen, and of several that claim the same, the others learn who was first.
 */
export async function perform(
  action: Action & { title?: string },
  { uri, input, actor, shown }: { uri: string; input: Values; actor: string; shown?: string },
  place: Place,
  what = "The action",
): Promise<Outcome> {
  const { title, when = {}, exclusive = false } = action;
  const valid = validate(action.input ?? {}, input);
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const { resource, isOffline } = await place.latest({ uri, exclusive });
    refuseUnseen(resource, shown);
    refuse(resource, when, title);
    const result = checkResult(await action.run({ resource, input: valid, actor }), what);
    const { revision: base } = resource;
    const written = await place.change({ uri, base, result, actor, exclusive, isOffline });
    if (written === "outdated") continue;
    const { message = null } = result;
    return { uri, dir: resource.dir, message, tentative: written === "tentative" };
  }
  throw new Error("Others keep changing this resource. Try again.");
}

/** Nobody can agree to what they have not seen. `shown` is the version that was in front of them, if that matters. */
export function refuseUnseen({ revision }: Resource, shown?: string): void {
  if (shown !== undefined && shown !== revision) throw new Error(CHANGED);
}

/** A field that is not set rules nothing out. */
export function refuse(resource: Resource, when: NonNullable<Action["when"]>, title?: string) {
  for (const [field, values] of Object.entries(when)) {
    const value = resource.meta[field];
    if (value === undefined || values.includes(value)) continue;
    const what = title ? `"${title}"` : "This";
    throw new Error(`${what} is not possible while ${field} is ${JSON.stringify(value)}`);
  }
}
