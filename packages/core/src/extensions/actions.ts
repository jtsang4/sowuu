import { Unavailable } from "@sowuu/sdk";
import type { ActionResult, Values } from "@sowuu/sdk";
import { format, update } from "../document.ts";
import { CANNOT_ACT } from "../messages.ts";
import { INDEX, isWithin, pathOf, randomId, uriOf } from "../names.ts";
import type { Revision } from "../model.ts";
import type { Store } from "../store.ts";
import { checkContent, checkResult } from "./answers.ts";
import { validate } from "./fields.ts";
import type { ExtensionManager } from "./manager.ts";
import type { ActionInfo, TypeInfo } from "./protocol.ts";

const SPACE = "personal";

export interface ActionOutcome {
  uri: string;
  message: string | null;
  /** The server could not be asked, so another device may have acted first. */
  tentative: boolean;
}

export interface Change {
  message: string | null;
  /** What the action changed. Null when it changed nothing. */
  revision: string | null;
}

/**
 * Runs a change on the newest version and lets the server accept only the first of several devices.
 * `behind` means that another device was first and the change has been taken back.
 */
export type Exclusively = (
  path: string,
  change: () => Promise<Change>,
) => Promise<Change & { result: "accepted" | "behind" | "offline" }>;

/** Runs the actions that extensions define for their resource types. */
export class Actions {
  readonly #store: Store;
  readonly #manager: ExtensionManager;
  readonly #exclusively: Exclusively;

  constructor(store: Store, manager: ExtensionManager, exclusively: Exclusively) {
    this.#store = store;
    this.#manager = manager;
    this.#exclusively = exclusively;
  }

  types(): (TypeInfo & { extension: string })[] {
    return this.#manager
      .ready()
      .flatMap(({ id, contributions }) =>
        contributions.types.map((t) => ({ ...t, extension: id })),
      );
  }

  /** `target` is a resource, or a type such as `todo` for the action `create`. */
  async act(request: {
    target: string;
    action: string;
    input?: Values;
    actor?: string;
  }): Promise<ActionOutcome> {
    const { target, action, input = {}, actor = "user" } = request;
    const path = pathOf(target);
    const isKnown =
      action === "create" ? this.#creatable(path) : this.#typeOf(path)?.actions[action];
    if (!isKnown) await this.#manager.started();
    if (action === "create") return this.#create(path, input, actor);
    const type = this.#typeOf(path);
    const definition = type?.actions[action];
    if (!type || !definition) {
      const absent = type ? undefined : this.#absent(path);
      if (absent) throw new Error(absent);
      const known = Object.keys(type?.actions ?? {}).join(", ") || "none";
      throw new Error(`No action "${action}" for ${target}. Available: ${known}`);
    }
    const valid = validate(definition.input ?? {}, input);
    const run = () => this.#run(type, definition, action, path, valid, actor);
    const uri = uriOf(path);
    if (!definition.exclusive) return { uri, message: (await run()).message, tentative: false };

    for (let attempt = 0; attempt < 5; attempt++) {
      const { message, result } = await this.#exclusively(path, run);
      if (result !== "behind") return { uri, message, tentative: result === "offline" };
    }
    throw new Error("Other devices keep changing this resource. Try again.");
  }

  #typeOf(path: string): (TypeInfo & { extension: string }) | undefined {
    const bare = path.split("/").slice(1).join("/");
    return this.types()
      .filter((t) => isWithin(bare, t.id))
      .sort((a, b) => b.id.length - a.id.length)[0];
  }

  /** The resource is here, but the extension that knows what to do with it is not active. */
  #absent(path: string): string | undefined {
    const bare = path.split("/").slice(1).join("/");
    const owner = this.#manager
      .list()
      .find((e) => e.state !== "ready" && e.owns.some((o) => isWithin(bare, o) || path === o));
    if (!owner) return undefined;
    return `The extension "${owner.title}" is not ready on this device: ${this.#manager.explain(owner.id)}`;
  }

  #creatable(target: string): (TypeInfo & { extension: string }) | undefined {
    return this.types().find((t) => target === t.id || target.endsWith(`/${t.id}`));
  }

  async #create(target: string, input: Values, actor: string): Promise<ActionOutcome> {
    const type = this.#creatable(target);
    if (!type?.create)
      throw new Error(this.#absent(target) ?? `"${target}" is not a type that can be created`);
    const space = target === type.id ? SPACE : target.slice(0, -type.id.length - 1);
    const valid = validate(type.create.input, input);
    const extension = this.#manager.get(type.extension);
    if (!extension) throw new Error(this.#absent(target));
    const answer = await extension.call("types", "create", { type: type.id, input: valid, actor });
    const content = checkContent(answer, `\`create\` of "${type.id}"`);
    const path = `${space}/${type.id}/${randomId(6)}`;
    const text = format({ title: content.title, ...content.meta }, content.body);
    this.#store.put(path, { ...content.files, [INDEX]: text }, { kind: "authored", actor });
    return { uri: uriOf(path), message: null, tentative: false };
  }

  async #run(
    type: TypeInfo & { extension: string },
    { title, when = {}, byCollector = false }: ActionInfo,
    action: string,
    path: string,
    input: Values,
    actor: string,
  ): Promise<Change> {
    this.#store.refresh(path);
    const resource = this.#store.read(path);
    if (!resource) throw new Error(`No resource at ${uriOf(path)}`);
    for (const [field, values] of Object.entries(when)) {
      const value = resource.meta[field];
      if (value !== undefined && !values.includes(value)) {
        throw new Error(`"${title}" is not possible while ${field} is ${JSON.stringify(value)}`);
      }
    }
    const extension = this.#manager.get(type.extension);
    if (!extension) throw new Error(this.#absent(path));
    const part = byCollector ? "collector" : "types";
    const call = { type: type.id, action, resource, input, actor };
    const answer = await extension.call(part, "act", call).catch((error: Error) => {
      if (error instanceof Unavailable) error.message = CANNOT_ACT + error.message;
      throw error;
    });
    const result = checkResult(answer, `The action "${action}"`);
    this.#store.refresh(path);
    if (!byCollector && this.#store.row(path)?.head !== resource.revision) {
      // Someone edited it while the extension was thinking. What a collector did outside of Sowuu, such
      // as sending an answer, must not happen twice.
      return this.#run(type, { title, when }, action, path, input, actor);
    }
    const head = this.#apply(path, result, actor);
    const revision = head && head.actor === actor && head.id !== resource.revision ? head.id : null;
    return { message: result.message ?? null, revision };
  }

  #apply(path: string, result: ActionResult, actor: string): Revision | null {
    if (result.delete) return this.#store.delete(path, actor);
    const set = { ...result.set, ...(result.title !== undefined && { title: result.title }) };
    return this.#store.put(
      path,
      (head) => {
        const files = Object.fromEntries((head as Revision).files.map((f) => [f.path, f]));
        const text = this.#store.blobs.read(files[INDEX]!)!.toString("utf8");
        return { ...files, ...result.files, [INDEX]: update(text, set, result.body) };
      },
      { actor },
    );
  }
}
