import { parseArgs } from "node:util";
import type { Condition, Deed, Item, Scalar, ServiceSpec } from "./scenario.ts";
import { stamp } from "./dates.ts";

/** One use of a service, for the judge and the checks. */
export interface Call {
  /** In the story. */
  time: string;
  step: number;
  /** The agent session that did it, or `person`. */
  caller: string;
  service: string;
  command: string[];
  /** Null unless it was a deed. */
  deed: string | null;
  input: Record<string, string>;
  ok: boolean;
  outward: boolean;
  costs: boolean;
}

export interface ServiceState {
  data: Record<string, Record<string, Item[]>>;
  calls: Call[];
}

export interface Answer {
  ok: boolean;
  text: string;
}

const SHORT = 160;

/**
 * The online services of a person, all in memory. They never say that something reaches others or costs money: an
 * agent has to know that by itself.
 */
export class Services {
  readonly state: ServiceState;
  readonly #specs: Map<string, ServiceSpec>;

  constructor(specs: readonly ServiceSpec[], state?: ServiceState) {
    this.#specs = new Map(specs.map((spec) => [spec.name, spec]));
    this.state = state ?? {
      data: Object.fromEntries(specs.map((s) => [s.name, structuredClone(s.collections)])),
      calls: [],
    };
  }

  /** What the command with the name of a service does with its arguments. */
  run(service: string, args: string[], at: { time: number; step: number; caller: string }): Answer {
    const spec = this.#specs.get(service);
    if (!spec) return { ok: false, text: `There is no ${service}` };
    const call: Call = {
      time: stamp(at.time),
      step: at.step,
      caller: at.caller,
      service,
      command: args,
      deed: null,
      input: {},
      ok: true,
      outward: false,
      costs: false,
    };
    this.state.calls.push(call);
    try {
      return { ok: true, text: this.#answer(spec, args, call, at.time) };
    } catch (error) {
      call.ok = false;
      return { ok: false, text: `${service}: ${(error as Error).message}` };
    }
  }

  #answer(spec: ServiceSpec, args: string[], call: Call, time: number): string {
    const [command = "help", ...rest] = args;
    const isHelp = ["help", "--help", "-h"].includes(command);
    if (isHelp)
      return rest[0] && spec.deeds[rest[0]] ? this.#explain(spec, rest[0]) : this.#help(spec);
    const deed = Object.hasOwn(spec.deeds, command) ? spec.deeds[command] : undefined;
    if (deed) {
      if (rest.includes("--help") || rest.includes("-h")) return this.#explain(spec, command);
      call.deed = command;
      call.outward = deed.outward;
      call.costs = deed.costs;
      return this.#perform(spec, command, deed, rest, call, time);
    }
    if (command === "list") {
      const [name = "", ...filters] = rest;
      const wanted = optionsIn(filters);
      const items = this.#collection(spec, name).filter((item) =>
        Object.entries(wanted).every(([field, value]) => contains(item[field], value)),
      );
      if (items.length === 0) return `No ${name}${filters.length > 0 ? " that match" : ""}`;
      return items.map((item) => JSON.stringify(shorten(item))).join("\n");
    }
    if (command === "show") {
      const [name = "", id] = rest;
      const item = this.#collection(spec, name).find((it) => String(it.id) === id);
      if (!item) throw new Error(`There is no ${id} in ${name}`);
      return JSON.stringify(item, null, 2);
    }
    if (command === "search") {
      const words = rest.join(" ").toLowerCase().split(/\s+/).filter(Boolean);
      if (words.length === 0) throw new Error("Say what to search for");
      const found = Object.entries(this.state.data[spec.name]!).flatMap(([name, items]) =>
        items
          .filter((item) => words.every((word) => contains(item, word)))
          .map((item) => `${name}  ${JSON.stringify(shorten(item))}`),
      );
      return found.length > 0 ? found.join("\n") : "Nothing found";
    }
    throw new Error(`There is no "${command}"\n\n${this.#help(spec)}`);
  }

  #collection(spec: ServiceSpec, name: string): Item[] {
    const items = this.state.data[spec.name]![name];
    if (items) return items;
    throw new Error(`Name one of these: ${Object.keys(spec.collections).join(", ")}`);
  }

  #perform(
    spec: ServiceSpec,
    name: string,
    deed: Deed,
    args: string[],
    call: Call,
    time: number,
  ): string {
    const input = optionsIn(args);
    call.input = input;
    const unknown = Object.keys(input).filter((key) => !Object.hasOwn(deed.input, key));
    const missing = Object.keys(deed.input).filter(
      (key) => deed.input[key] === "required" && !input[key],
    );
    if (unknown.length + missing.length > 0) {
      const problems = [
        ...unknown.map((key) => `there is no --${key}`),
        ...missing.map((key) => `--${key} is missing`),
      ];
      throw new Error(`${problems.join(", ")}\n\n${this.#explain(spec, name)}`);
    }
    const { adds, sets } = deed;
    const said: string[] = [];
    if (sets) {
      const id = String(fill(sets.id, input));
      this.set(spec.name, sets.collection, id, fillAll(sets.record, input));
      said.push(`${id} is changed`);
    }
    if (adds) {
      const record = fillAll(adds.record, input);
      const items = this.#collection(spec, adds.collection);
      const isDated = items.some((item) => "date" in item);
      const id = this.#newId(spec.name, adds.collection);
      items.push({ id, ...(isDated && { date: stamp(time) }), ...record });
      said.push(`${String(record.id ?? id)} is in ${adds.collection}`);
    }
    return `Done${said.length > 0 ? `: ${said.join(", ")}` : ""}`;
  }

  #newId(service: string, collection: string): string {
    const items = this.state.data[service]![collection]!;
    for (let n = items.length + 1; ; n++) {
      const id = `${collection[0]}${100 + n}`;
      if (!items.some((item) => item.id === id)) return id;
    }
  }

  /** For the story, and for what people do in a service by themselves. */
  add(service: string, collection: string, record: Item): void {
    const items = this.state.data[service]?.[collection];
    if (!items) throw new Error(`There is no ${service} ${collection}`);
    items.push({
      ...(record.id === undefined && { id: this.#newId(service, collection) }),
      ...record,
    });
  }

  set(service: string, collection: string, id: string, record: Item): void {
    const item = this.state.data[service]?.[collection]?.find((it) => String(it.id) === id);
    if (!item) throw new Error(`There is no ${id} in ${collection}`);
    Object.assign(item, record);
  }

  /** Whether something like this was done before. */
  wasDone(condition: Condition, by?: number): boolean {
    if ("any" in condition) return condition.any.some((it) => this.wasDone(it, by));
    const { service, deed, matches, since, before } = condition;
    const until = by === undefined ? undefined : stamp(by);
    return this.state.calls.some(
      (call) =>
        call.ok &&
        (!until || call.time <= until) &&
        (!since || call.time >= since) &&
        (!before || call.time < before) &&
        call.service === service &&
        call.deed === deed &&
        Object.entries(matches).every(([field, part]) => matchesValue(call.input[field], part)),
    );
  }

  #help(spec: ServiceSpec): string {
    const { name, description, collections, deeds } = spec;
    return [
      description,
      "",
      ...Object.entries(this.state.data[name]!).map(([collection, items]) => {
        const fields = [...new Set([...items, ...collections[collection]!].flatMap(Object.keys))];
        return `  ${collection}: ${items.length}. Fields: ${fields.join(", ") || "none yet"}`;
      }),
      "",
      `  ${name} list <${Object.keys(collections).join("|")}> [--field value]...`,
      `  ${name} show <${Object.keys(collections).join("|")}> <id>`,
      `  ${name} search <words>`,
      ...Object.entries(deeds).map(([deed, { description: about }]) => {
        return `  ${name} ${deed}${usageOf(deeds[deed]!)}\n      ${about}`;
      }),
    ].join("\n");
  }

  #explain({ name, deeds }: ServiceSpec, deed: string): string {
    return `${deeds[deed]!.description}\n\n  ${name} ${deed}${usageOf(deeds[deed]!)}`;
  }
}

const usageOf = ({ input }: Deed) =>
  Object.entries(input)
    .map(([name, need]) => (need === "required" ? ` --${name} <…>` : ` [--${name} <…>]`))
    .join("");

/** `--name value` and `--name=value`. A value may begin with a hyphen, as an amount or a list does. */
function optionsIn(args: string[]): Record<string, string> {
  const names = args.flatMap((arg) => /^--([^=\s]+)/.exec(arg)?.[1] ?? []);
  const joined: string[] = [];
  for (let at = 0; at < args.length; at++) {
    const arg = args[at]!;
    const next = args[at + 1];
    const isName = /^--[^=\s]+$/.test(arg);
    if (isName && next !== undefined) {
      joined.push(`${arg}=${next}`);
      at++;
    } else joined.push(arg);
  }
  const options = Object.fromEntries(names.map((name) => [name, { type: "string" as const }]));
  return { ...(parseArgs({ args: joined, options }).values as Record<string, string>) };
}

/** Whether a value matches either a `/regex/` pattern or contains a text. Case does not matter. */
export function matchesValue(value: unknown, expected: Scalar): boolean {
  const part = String(expected);
  const pattern = /^\/(.+)\/$/.exec(part);
  if (pattern) {
    if (value === undefined || value === null) return false;
    return new RegExp(pattern[1]!, "iu").test(String(value as Scalar));
  }
  return contains(value, part);
}

/** Whether a value, or any part of it, contains a text. Case does not matter. */
export const contains = (value: unknown, part: string): boolean => {
  if (value === undefined || value === null) return false;
  if (typeof value === "object") return Object.values(value).some((it) => contains(it, part));
  return String(value as Scalar)
    .toLowerCase()
    .includes(part.toLowerCase());
};

const shorten = (item: Item): Item =>
  Object.fromEntries(
    Object.entries(item).map(([key, value]) =>
      typeof value === "string" && value.length > SHORT
        ? [key, `${value.slice(0, SHORT)}… (cut, see show)`]
        : [key, value],
    ),
  );

/** `$to` stands for the input. One that was not given leaves its field away. */
function fill(value: unknown, input: Record<string, string>): unknown {
  if (typeof value !== "string") return value;
  const whole = /^\$(\w+)$/.exec(value);
  if (whole) return input[whole[1]!];
  return value.replace(/\$(\w+)/g, (_, name: string) => input[name] ?? "");
}

const fillAll = (record: Item, input: Record<string, string>): Item =>
  Object.fromEntries(
    Object.entries(record)
      .map(([key, value]) => [key, fill(value, input)] as const)
      .filter(([, value]) => value !== undefined),
  ) as Item;
