import { Unavailable } from "@sowuu/sdk";
import type {
  ActionResult,
  OverviewCondition,
  ResourceContent,
  ResourceSummary,
  Values,
} from "@sowuu/sdk";
import type { Outcome } from "@sowuu/sdk/script";
import type { DateValue } from "@sowuu/ui/dates";
import { matches, matchesAmong, overviewConditions, shownFrom, standingOf } from "../dates.ts";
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
    return this.#itemsOf(this.types(), ({ overview }) => overview);
  }

  /** Those that would be there if their extension were on. Where another type fits, it has decided already. */
  behindOff() {
    const on = this.types();
    const off = this.#manager.idleTypes().filter(({ isOff }) => isOff);
    return this.#itemsOf(off, ({ overview }) => overview).filter(
      ({ item }) => !on.some(({ id }) => isWithin(item.type, id)),
    );
  }

  /** What is open after the date that its type names, the latest first, and when the next date passes. */
  overdue(now: number) {
    return this.#overdueOf(this.types(), now);
  }

  /** Overdue items whose extension is turned off, unless an active type covers them. */
  overdueBehindOff(now: number) {
    const on = this.types();
    const off = this.#manager.idleTypes().filter(({ isOff }) => isOff);
    return this.#overdueOf(off, now).late.filter(
      ({ item }) => !on.some(({ id }) => isWithin(item.type, id)),
    );
  }

  #overdueOf<T extends TypeInfo>(types: T[], now: number) {
    const late: { item: ResourceSummary; type: T; date: DateValue }[] = [];
    const ahead: { item: ResourceSummary; type: T; date: DateValue }[] = [];
    let next = Infinity;
    const isOpen = ({ date }: TypeInfo) =>
      // An unset field rules nothing out there.
      date?.overdue &&
      Object.fromEntries(Object.entries(date.overdue).map(([field, v]) => [field, [...v, null]]));
    for (const { item, type } of this.#itemsOf(types, isOpen)) {
      if (item.conflicted) continue;
      const standing = standingOf(item.meta, type.date!, now);
      if (standing.state === "overdue") late.push({ item, type, date: standing.date });
      if (standing.state === "ahead") {
        ahead.push({ item, type, date: standing.date });
        const enters = shownFrom(standing.date);
        if (enters > now) next = Math.min(next, enters);
        next = Math.min(next, standing.date.end);
      }
    }
    late.sort((a, b) => b.date.end - a.date.end || b.item.updated - a.item.updated);
    ahead.sort((a, b) => a.date.end - b.date.end || b.item.updated - a.item.updated);
    return { late, ahead, next };
  }

  /** Each resource once, under the most specific of these types. */
  #itemsOf<T extends TypeInfo>(all: T[], conditionOf: (type: T) => OverviewCondition | undefined) {
    const types = all.toSorted((a, b) => b.id.length - a.id.length);
    return types.flatMap((type) => {
      const condition = conditionOf(type);
      if (!condition) return [];
      const seen = new Set<string>();
      return overviewConditions(condition).flatMap((among) =>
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

  /** Whether nothing is left to do about it, as far as its type says what that would be. */
  settled() {
    const types = this.types().sort((a, b) => b.id.length - a.id.length);
    return (type: string, meta: Values): boolean => {
      const { overview, date } = types.find(({ id }) => isWithin(type, id)) ?? {};
      if (!overview && !date?.overdue) return false;
      return !(
        (overview && matchesAmong(meta, overview)) ||
        (date?.overdue && matches(meta, date.overdue))
      );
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
