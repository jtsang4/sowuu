import { Unavailable } from "@sowuu/sdk";
import type { ActionResult, ResourceContent, ResourceSummary, Values } from "@sowuu/sdk";
import type { Outcome } from "@sowuu/sdk/script";
import type { DateValue } from "@sowuu/ui/dates";
import { matches, matchesAmong, overviewConditions, standingOf } from "../dates.ts";
import { format, update } from "../document.ts";
import { CANNOT_ACT, ONLY_MIRRORS } from "../messages.ts";
import { INDEX, isWithin, pathOf, randomId, typeOf, uriOf } from "../names.ts";
import type { Resource } from "@sowuu/sdk";
import type { Revision } from "../model.ts";
import type { Store } from "../store.ts";
import { checkContent, checkResult } from "./answers.ts";
import { validate } from "./fields.ts";
import type { ExtensionManager } from "./manager.ts";
import { perform, refuse, refuseUnseen } from "./perform.ts";
import type { ChangeRequest, Latest, Place, Written } from "./perform.ts";
import type { TypeInfo } from "./protocol.ts";

const SPACE = "personal";

/** What an exclusive action needs from the server. */
export interface Referee {
  /** Gets the newest version. Returns false without a connection. */
  catchUp(path: string): Promise<boolean>;
  /**
   * Writes a change and lets the server accept only the first of several devices. `write` returns the
   * revision, or null if nothing changed, or undefined if the change does not fit any more.
   */
  first(path: string, write: () => string | null | undefined, isOffline: boolean): Promise<Written>;
}

/** Runs the actions that extensions define for their resource types. */
export class Actions implements Place {
  readonly #store: Store;
  readonly #manager: ExtensionManager;
  readonly #referee: Referee;

  constructor(store: Store, manager: ExtensionManager, referee: Referee) {
    this.#store = store;
    this.#manager = manager;
    this.#referee = referee;
  }

  types(): (TypeInfo & { extension: string })[] {
    return this.#manager
      .ready()
      .flatMap(({ id, contributions }) =>
        contributions.types.map((t) => ({ ...t, extension: id })),
      );
  }

  /** The resources that belong on the Overview, as their types say. */
  onOverview() {
    const types = this.types().sort((a, b) => b.id.length - a.id.length);
    return types.flatMap((type) => {
      if (!type.overview) return [];
      const seen = new Set<string>();
      return overviewConditions(type.overview).flatMap((among) =>
        this.#store
          .list(type.id, { among })
          .filter((item) => {
            if (seen.has(item.uri)) return false;
            if (types.find(({ id }) => isWithin(item.type, id)) !== type) return false;
            seen.add(item.uri);
            return true;
          })
          .map((item) => ({ item, type })),
      );
    });
  }

  /**
   * Resources whose type names a date that can be overdue and whose date has passed while still open.
   * Also returns the earliest upcoming deadline among them, so the Overview refreshes when one turns overdue.
   */
  overdue(now = Date.now()): {
    items: { item: ResourceSummary; type: TypeInfo & { extension: string }; date: DateValue }[];
    next: number | null;
  } {
    const types = this.types().sort((a, b) => b.id.length - a.id.length);
    const items: {
      item: ResourceSummary;
      type: TypeInfo & { extension: string };
      date: DateValue;
    }[] = [];
    let next: number | null = null;
    for (const type of types) {
      if (!type.date?.overdue) continue;
      for (const item of this.#store.list(type.id)) {
        if (item.conflicted) continue;
        if (types.find(({ id }) => isWithin(item.type, id)) !== type) continue;
        const standing = standingOf(item.meta, type.date, now);
        if (standing.state === "overdue") {
          items.push({ item, type, date: standing.date });
        } else if (standing.state === "ahead") {
          next = next === null ? standing.date.end : Math.min(next, standing.date.end);
        }
      }
    }
    items.sort((a, b) => a.date.end - b.date.end || a.item.updated - b.item.updated);
    return { items, next };
  }

  /**
   * Whether the resource's most-specific ready type considers it settled: closed under `date.overdue`
   * and no longer open under `overview`. Types without either lifecycle rule are never settled.
   */
  settledChecker(): (type: string, meta: Values) => boolean {
    const types = this.types().sort((a, b) => b.id.length - a.id.length);
    return (type, meta) => {
      const def = types.find(({ id }) => isWithin(type, id));
      if (!def || (def.overview === undefined && def.date?.overdue === undefined)) return false;
      const isOpen = def.overview !== undefined && matchesAmong(meta, def.overview);
      const isActive = def.date?.overdue !== undefined && matches(meta, def.date.overdue);
      return !isOpen && !isActive;
    };
  }

  /** `target` is a resource, or a type such as `todo` for the action `create`. */
  async act(request: {
    target: string;
    action: string;
    input?: Values;
    actor?: string;
    /** The revision that the person had in front of them. */
    seen?: string;
  }): Promise<Outcome> {
    const { target, action, input = {}, actor = "user", seen } = request;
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
    const what = `The action "${action}"`;
    const part = definition.byCollector ? "collector" : "types";
    const run = (call: { resource: Resource; input: Values; actor: string }) => {
      const extension = this.#manager.get(type.extension);
      if (!extension) throw new Error(this.#absent(path));
      return extension
        .call(part, "act", { type: type.id, action, ...call, ...(seen !== undefined && { seen }) })
        .catch((error: Error) => {
          if (error instanceof Unavailable) error.message = CANNOT_ACT + error.message;
          throw error;
        });
    };
    const uri = uriOf(path);
    if (!definition.byCollector) {
      return perform({ ...definition, run }, { uri, input, actor, seen }, this, what);
    }
    this.#refuseOnMirror();
    // What a collector did outside of Sowuu, such as sending an answer, must not happen twice.
    const valid = validate(definition.input ?? {}, input);
    const resource = this.#read(path);
    refuseUnseen(resource, seen);
    refuse(resource, definition.when ?? {}, definition.title);
    const result = checkResult(await run({ resource, input: valid, actor }), what);
    this.#store.refresh(path);
    this.#apply(path, result, actor);
    return { uri, dir: resource.dir, message: result.message ?? null, tentative: false };
  }

  // Changes that a button or a script computed

  async latest({ uri, exclusive }: { uri: string; exclusive: boolean }): Promise<Latest> {
    const path = pathOf(uri);
    const isOffline = exclusive && !(await this.#referee.catchUp(path));
    return { resource: this.#read(path), isOffline };
  }

  async change(request: ChangeRequest): Promise<Written> {
    this.#refuseOnMirror();
    const { uri, base, result, actor, exclusive, isOffline } = request;
    const path = pathOf(uri);
    const write = () => {
      this.#store.refresh(path);
      if (this.#store.row(path)?.head !== base) return undefined;
      // A check without a change must not reformat the file and give an edit the caller's name.
      if (
        !result.delete &&
        result.title === undefined &&
        result.body === undefined &&
        !Object.keys(result.set ?? {}).length &&
        !Object.keys(result.files ?? {}).length
      )
        return null;
      const head = this.#apply(path, result, actor);
      return head && head.actor === actor && head.id !== base ? head.id : null;
    };
    if (exclusive) return this.#referee.first(path, write, isOffline);
    return write() === undefined ? "outdated" : "saved";
  }

  create(type: string, content: ResourceContent, actor: string, space = SPACE): Outcome {
    this.#refuseOnMirror();
    const path = `${space}/${type}/${randomId(6)}`;
    const text = format({ title: content.title, ...content.meta }, content.body);
    this.#store.put(path, { ...content.files, [INDEX]: text }, { kind: "authored", actor });
    return { uri: uriOf(path), dir: this.#store.placeOf(path), message: null, tentative: false };
  }

  #refuseOnMirror(): void {
    if (this.#store.policy.mirror) throw new Error(ONLY_MIRRORS);
  }

  #typeOf(path: string): (TypeInfo & { extension: string }) | undefined {
    const bare = typeOf(path);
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

  async #create(target: string, input: Values, actor: string): Promise<Outcome> {
    const type = this.#creatable(target);
    if (!type?.create)
      throw new Error(this.#absent(target) ?? `"${target}" is not a type that can be created`);
    const space = target === type.id ? SPACE : target.slice(0, -type.id.length - 1);
    const valid = validate(type.create.input, input);
    const extension = this.#manager.get(type.extension);
    if (!extension) throw new Error(this.#absent(target));
    const answer = await extension.call("types", "create", { type: type.id, input: valid, actor });
    return this.create(type.id, checkContent(answer, `\`create\` of "${type.id}"`), actor, space);
  }

  #read(path: string): Resource {
    this.#store.refresh(path);
    const resource = this.#store.read(path);
    if (!resource) throw new Error(`No resource at ${uriOf(path)}`);
    return resource;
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
