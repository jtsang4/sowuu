import type { ActionResult, ResourceSummary, Values } from "@sowuu/sdk";
import { format, update } from "../document.ts";
import { INDEX, isResourcePath, isWithin, pathOf, randomId, uriOf } from "../names.ts";
import type { Store } from "../store.ts";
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

/**
 * Runs a change on the newest version and lets the server accept only the first of several devices.
 * `behind` means that another device was first and the change has been taken back.
 */
export type Exclusively = <T>(
  path: string,
  change: () => Promise<T>,
) => Promise<{ value: T; result: "accepted" | "behind" | "offline" }>;

/** Runs the actions that extensions define for their resource types, and their processors. */
export class Actions {
  readonly #store: Store;
  readonly #manager: ExtensionManager;
  readonly #exclusively: Exclusively;
  readonly #pending = new Map<string, Map<string, ResourceSummary>>();
  readonly #runs = new Map<string, number[]>();
  #timer: NodeJS.Timeout | undefined;

  constructor(store: Store, manager: ExtensionManager, exclusively: Exclusively) {
    this.#store = store;
    this.#manager = manager;
    this.#exclusively = exclusively;
  }

  types(): (TypeInfo & { extension: string })[] {
    return this.#manager
      .running()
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
    if (action === "create") return this.#create(path, input, actor);
    const type = this.#typeOf(path);
    const definition = type?.actions[action];
    if (!type || !definition) {
      const known = Object.keys(type?.actions ?? {}).join(", ") || "none";
      throw new Error(`No action "${action}" for ${target}. Available: ${known}`);
    }
    const valid = validate(definition.input ?? {}, input);
    const run = () => this.#run(type, definition, action, path, valid, actor);
    if (!definition.exclusive) return { ...(await run()), tentative: false };

    for (let attempt = 0; attempt < 5; attempt++) {
      const { value, result } = await this.#exclusively(path, run);
      if (result !== "behind") return { ...value, tentative: result === "offline" };
    }
    throw new Error("Other devices keep changing this resource. Try again.");
  }

  #typeOf(path: string): (TypeInfo & { extension: string }) | undefined {
    const bare = path.split("/").slice(1).join("/");
    return this.types()
      .filter((t) => isWithin(bare, t.id))
      .sort((a, b) => b.id.length - a.id.length)[0];
  }

  async #create(target: string, input: Values, actor: string): Promise<ActionOutcome> {
    const type = this.types().find((t) => target === t.id || target.endsWith(`/${t.id}`));
    if (!type?.create) throw new Error(`"${target}" is not a type that can be created`);
    const space = target === type.id ? SPACE : target.slice(0, -type.id.length - 1);
    const valid = validate(type.create.input, input);
    const process = this.#manager.get(type.extension)?.process;
    const content = await process!.call("create", { type: type.id, input: valid, actor });
    const path = `${space}/${type.id}/${randomId(6)}`;
    const text = format({ title: content.title, ...content.meta }, content.body);
    this.#store.put(path, { ...content.files, [INDEX]: text }, { kind: "authored", actor });
    return { uri: uriOf(path), message: null, tentative: false };
  }

  async #run(
    type: TypeInfo & { extension: string },
    { title }: ActionInfo,
    action: string,
    path: string,
    input: Values,
    actor: string,
  ): Promise<Omit<ActionOutcome, "tentative">> {
    this.#store.refresh(path);
    const resource = this.#store.read(path);
    if (!resource) throw new Error(`No resource at ${uriOf(path)}`);
    const process = this.#manager.get(type.extension)?.process;
    if (!process) throw new Error(`The extension for "${title}" is not running`);
    const call = { type: type.id, action, resource, input, actor };
    const result = await process.call("act", call);
    if (this.#store.row(path)?.head !== resource.revision) {
      // Someone edited it while the extension was thinking.
      return this.#run(type, { title }, action, path, input, actor);
    }
    this.#apply(path, result, actor);
    return { uri: uriOf(path), message: result.message ?? null };
  }

  #apply(path: string, result: ActionResult, actor: string): void {
    if (result.delete) return this.#store.delete(path, actor);
    const head = this.#store.head(path)!;
    const files = Object.fromEntries(head.files.map((f) => [f.path, f]));
    const text = this.#store.blobs.read(files[INDEX]!)!.toString("utf8");
    const set = { ...result.set, ...(result.title !== undefined && { title: result.title }) };
    this.#store.put(
      path,
      { ...files, ...result.files, [INDEX]: update(text, set, result.body) },
      { actor },
    );
  }

  // Processors

  /** Collects changes and runs the processors that watch them a moment later. */
  onChange(paths: string[]): void {
    for (const { id, contributions } of this.#manager.running()) {
      if (!this.#manager.processesHere(id)) continue;
      for (const processor of contributions.processors) {
        for (const path of paths) {
          const row = this.#store.row(path);
          const bare = path.split("/").slice(1).join("/");
          if (!row || !processor.watches.some((w) => isWithin(bare, w))) continue;
          if (this.#store.head(path)?.origin?.extension === id) continue;
          const key = `${id}\0${processor.id}`;
          const changed = this.#pending.get(key) ?? new Map<string, ResourceSummary>();
          this.#pending.set(key, changed);
          changed.set(path, {
            uri: uriOf(path),
            type: row.type,
            title: row.title,
            revision: row.head,
            updated: row.updated,
            meta: JSON.parse(row.meta) as Values,
          });
        }
      }
    }
    if (this.#pending.size > 0) {
      this.#timer ??= setTimeout(() => {
        this.#timer = undefined;
        void this.#process();
      }, 2000);
    }
  }

  async #process(): Promise<void> {
    const pending = [...this.#pending];
    this.#pending.clear();
    for (const [key, changed] of pending) {
      const [id, processor] = key.split("\0") as [string, string];
      const running = this.#manager.get(id);
      if (!running?.process) continue;
      // Extensions can trigger each other in a circle, which nobody would notice until the bill.
      const recent = (this.#runs.get(key) ?? []).filter((t) => t > Date.now() - 600_000);
      if (recent.length >= 60) {
        this.#store.notice("processor", null, `${id}/${processor} ran too often and was paused.`);
        continue;
      }
      this.#runs.set(key, [...recent, Date.now()]);
      try {
        const outputs = await running.process.call("process", {
          processor,
          changed: [...changed.values()],
        });
        for (const { path, title, meta, body, files } of outputs) {
          const owned = running.package.manifest.owns.some((o) => isWithin(path, o));
          const full = `${SPACE}/${path}`;
          if (!owned || !isResourcePath(full)) throw new Error(`It may not write ${path}`);
          this.#store.put(
            full,
            { ...files, [INDEX]: format({ title, ...meta }, body) },
            { kind: "derived", origin: { extension: id } },
          );
        }
      } catch (error) {
        const reason = (error as Error).message;
        this.#store.notice("processor", null, `${id}/${processor} failed: ${reason}`);
      }
    }
  }

  stop(): void {
    clearTimeout(this.#timer);
  }
}
