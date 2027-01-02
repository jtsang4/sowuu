import { Unavailable } from "@sowuu/sdk";
import type { Fields, Values } from "@sowuu/sdk";
import { overviewConditions } from "../dates.ts";
import { INDEX, isResourcePath, uriOf } from "../names.ts";
import type { Store } from "../store.ts";
import { checkChanges } from "./answers.ts";
import type { Extension } from "./extension.ts";
import type { ExtensionManager } from "./manager.ts";
import type { Processors } from "./processors.ts";
import type { SourceInfo } from "./protocol.ts";
import type { SubscriptionInfo, Subscriptions } from "./subscriptions.ts";

export interface CheckReport {
  id: string;
  /** What works, in words. */
  passed: string[];
  /** What is wrong and has to be repaired. */
  errors: string[];
  /** What is allowed but probably a mistake. */
  warnings: string[];
  /** Commands that would try what this check could not. */
  untried: string[];
}

interface Parts {
  store: Store;
  manager: ExtensionManager;
  subscriptions: Subscriptions;
  processors: Processors;
}

const SPACE = "personal";
const SAMPLE = 20;

/**
 * Runs whatever an extension offers and looks for the mistakes that only show later: versions that
 * change on each check, cursors that stand still, or hosts that the manifest does not mention. It
 * runs sources and processors for real unless paused, and never runs notifiers, actions, or scripts.
 */
export async function checkExtension(id: string, parts: Parts): Promise<CheckReport> {
  const report: CheckReport = { id, passed: [], errors: [], warnings: [], untried: [] };
  const info = parts.manager.list().find((e) => e.id === id);
  const extension = parts.manager.get(id);
  if (!info) throw new Error(`No extension "${id}"`);
  if (!extension) {
    report.errors.push(info.error ?? "It is not running");
    return report;
  }
  report.passed.push("It compiles and starts");
  if (!info.description) {
    report.warnings.push("The manifest has no `description`. People read it before they install");
  }
  const { fields, values } = info.settings;
  const unset = Object.entries(fields).filter(
    ([name, field]) => field.required && values[name] === undefined,
  );
  if (unset.length > 0) {
    report.untried.push(`ext set ${id}${unset.map(([name]) => ` ${name}=…`).join("")}`);
  }
  const { sources, types, processors, extractors } = extension.contributions;
  // The author renamed or removed a source, such as the one that a new extension begins with.
  for (const { id: old, extension: owner, source } of parts.subscriptions.list()) {
    if (owner === id && !sources.some((s) => s.id === source)) parts.subscriptions.remove(old);
  }
  const params: Values[] = [];
  const paused = parts.subscriptions.isPaused;
  for (const source of sources) {
    if (source.notifies)
      report.untried.push(`auto add ${id}/${source.id}${paramsOf(source.params ?? {})}`);
    else if (!paused) params.push(...(await checkSource(source, extension, parts, report)));
  }

  if (!paused && processors.length > 0) {
    const failed = await parts.processors.runNow(extension);
    for (const { id: name, watches, interval } of processors) {
      const error = failed.get(name);
      if (error) report.errors.push(`Processor ${name}: ${error}`);
      else if (!interval && !parts.processors.hasWorked(extension, name)) {
        report.warnings.push(
          `Processor ${name} was not tried, because there is nothing below ${watches.join(", ")} yet`,
        );
      } else report.passed.push(`Processor ${name} runs`);
    }
  }
  if (paused) {
    const what = [
      sources.some((s) => !s.notifies) && "sources",
      processors.length > 0 && "processors",
    ]
      .filter(Boolean)
      .join(" and ");
    if (what) {
      report.warnings.push(`Automatic runs are paused, so ${what} did not run`);
      report.untried.push("auto resume");
    }
  }

  for (const extractor of extractors) {
    report.passed.push(
      `Extractor ${extractor.id} handles ${extractor.extensions.join(", ")} (${extractor.methods.join(", ") || "unavailable on this device"})`,
    );
  }
  const { hosts, secrets, actions } = await extension.observed();
  const done = new Set(actions);
  for (const type of types) {
    const inputs: [string, Fields][] = Object.entries(type.actions).map(([name, action]) => [
      name,
      action.input ?? {},
    ]);
    if (type.create) inputs.unshift(["create", type.create.input]);
    for (const [name, fields] of inputs) {
      const target = name === "create" ? type.id : `<path of a ${type.id}>`;
      if (done.has(`${type.id} ${name}`)) report.passed.push(`Action ${type.id} ${name} ran`);
      else report.untried.push(`press ${target} ${name}${optionsOf(fields)}`);
    }
  }

  for (const { id: type, overview } of types) {
    if (!overview) continue;
    const some = parts.store.list(type);
    if (some.length === 0) continue;
    const conditions = overviewConditions(overview);
    const missing = (condition: Record<string, readonly unknown[]>) =>
      Object.entries(condition)
        .filter(
          ([field, values]) =>
            !values.includes(null) && !some.some(({ meta }) => meta[field] !== undefined),
        )
        .map(([field]) => field);
    if (conditions.every((condition) => missing(condition).length > 0)) {
      for (const field of new Set(conditions.flatMap(missing))) {
        report.warnings.push(
          `\`overview\` of ${type} asks for \`${field}\`, which none of its resources has, so none of them waits (include \`null\` to match pages without \`${field}\`)`,
        );
      }
    }
  }

  const { permissions = {}, skill } = extension.package.manifest;
  const canChange = types.some((t) => t.create || Object.keys(t.actions).length > 0);
  if (canChange && skill === undefined) {
    report.warnings.push(
      "It has no `skill`. The app has its actions as buttons, but agents need instructions and scripts",
    );
  }
  const given = JSON.stringify(params);
  for (const host of hosts) {
    const isStated = (permissions.network ?? []).some((rule) =>
      rule.startsWith("*.") ? host.endsWith(rule.slice(1)) : hostOf(rule) === host,
    );
    // Whoever subscribes chose this address.
    if (isStated || given.includes(host)) continue;
    report.warnings.push(`It contacted ${host}, which is missing in \`permissions.network\``);
  }
  for (const name of secrets) {
    if (permissions.secrets?.includes(name)) continue;
    report.warnings.push(
      `It asked for the secret "${name}", which is missing in \`permissions.secrets\``,
    );
  }
  return report;
}

const hostOf = (rule: string) => rule.replace(/^\w+:\/\//, "").replace(/[:/].*$/, "");

const required = (fields: Fields) =>
  Object.entries(fields)
    .filter(([, field]) => field.required && field.default === undefined)
    .map(([name]) => name);

/** The parameters that have to be given, as they are written on the command line. */
const paramsOf = (fields: Fields) =>
  required(fields)
    .map((name) => ` ${name}=…`)
    .join("");

/** The same for the inputs of actions and scripts. */
export const optionsOf = (fields: Fields) =>
  required(fields)
    .map((name) => ` --${name} …`)
    .join("");

/** Returns the parameters it was tried with. */
async function checkSource(
  source: SourceInfo,
  extension: Extension,
  { store, subscriptions }: Parts,
  report: CheckReport,
): Promise<Values[]> {
  const name = `${extension.id}/${source.id}`;
  const allMine = () =>
    subscriptions
      .list()
      .filter((s) => s.extension === extension.id && s.source === source.id && s.here);
  const paused = allMine().filter((s) => !s.enabled);
  const enabled = () => allMine().filter((s) => s.enabled);
  if (enabled().length === 0) {
    if (paused.length > 0) {
      report.warnings.push(`Source ${name} is paused, so it did not run`);
      for (const s of paused) report.untried.push(`auto resume ${s.id}`);
      return [];
    }
    const missing = paramsOf(source.params ?? {});
    if (missing) {
      report.untried.push(`auto add ${name}${missing}`);
      return [];
    }
    subscriptions.add({ extension: extension.id, source: source.id });
  }
  const tried = enabled();
  for (const subscription of tried) {
    const before = report.errors.length;
    try {
      await checkSubscription(subscription, source, extension, { store, subscriptions }, report);
    } catch (error) {
      const { message } = error as Error;
      if (error instanceof Unavailable) {
        report.warnings.push(`Source ${name} says that this device cannot collect it: ${message}`);
        report.untried.push(`auto run ${subscription.id}`);
        continue;
      }
      report.errors.push(`Source ${name}: ${message}`);
    }
    if (report.errors.length === before) {
      const { length } = store.list(`${SPACE}/${source.writes}`);
      report.passed.push(
        `Source ${name} works. ${source.writes} has ${length} ${length === 1 ? "resource" : "resources"}`,
      );
    }
  }
  return tried.map((s) => paramsHere(s, { store, subscriptions }));
}

const paramsHere = (
  { id, params }: SubscriptionInfo,
  { store, subscriptions }: Pick<Parts, "store" | "subscriptions">,
): Values => ({ ...params, ...subscriptions.ownParams(id, store.device.id) });

async function checkSubscription(
  subscription: SubscriptionInfo,
  source: SourceInfo,
  extension: Extension,
  { store, subscriptions }: Pick<Parts, "store" | "subscriptions">,
  { errors, warnings }: CheckReport,
): Promise<void> {
  const { id } = subscription;
  const params = paramsHere(subscription, { store, subscriptions });
  const name = `Source ${extension.id}/${source.id}`;
  const ask = async () => {
    const call = { source: source.id, params, cursor: undefined };
    return checkChanges(await extension.call("collector", "changes", call));
  };
  const first = await ask();
  const versions = new Map(first.items.map((item) => [item.id, item.version]));
  if (versions.size < first.items.length) {
    errors.push(`${name}: \`changes\` returns the same ID more than once`);
  }
  const invalid = first.items.find((i) => !isResourcePath(`${SPACE}/${source.writes}/${i.id}`));
  if (invalid) {
    errors.push(`${name}: "${invalid.id}" is not a valid ID. \`ctx.safeId(text)\` makes one`);
    return;
  }
  if (source.authored && (first.more || first.items.length > 10)) {
    warnings.push(
      `${name}: sets \`authored: true\` and returned ${first.items.length} items at once. Use \`authored\` only for texts written for the user, not imports`,
    );
  }
  await subscriptions.run(id);

  const changed = (await ask()).items.filter(
    (item) => versions.has(item.id) && versions.get(item.id) !== item.version,
  );
  if (changed.length > 0) {
    warnings.push(
      `${name}: ${changed.length} of ${versions.size} items had another version a moment later, for ` +
        `example ${changed[0]!.id}. If they did not change, each check fetches and saves them again`,
    );
  }
  if (first.items.length === 0) {
    warnings.push(`${name} found no items, so \`fetch\` was not tried`);
    return;
  }
  const stored = first.items.slice(0, SAMPLE).flatMap((item) => {
    const resource = store.read(uriOf(`${SPACE}/${source.writes}/${item.id}`));
    return resource ? [resource] : [];
  });
  if (stored.length === 0) warnings.push(`${name}: \`fetch\` skipped each of the first items`);
  const empty = stored.filter((r) => !r.body.trim());
  if (empty.length > 0) {
    warnings.push(
      `${name}: ${empty.length} of ${stored.length} resources have no text, for example ` +
        `${empty[0]!.dir}. Search and agents read only ${INDEX}`,
    );
  }
  // Only their author can know whether devices with the same IDs collect the same.
  const { slug } = extension.device;
  const shared = first.items.find((item) => !names(item.id, slug));
  if (source.perDevice && shared) {
    warnings.push(
      `${name}: every device collects its own, but the ID "${shared.id}" does not say which device it is, so ` +
        "they would overwrite each other. Begin it with `ctx.device.slug`",
    );
  }
  const undated = stored.find(
    ({ meta: { date } }) =>
      date !== undefined && (typeof date !== "string" || Number.isNaN(Date.parse(date))),
  );
  if (undated) warnings.push(`${name}: the \`date\` of ${undated.dir} is not in ISO format`);
}

/** Whether a part of the ID is the device, or begins or ends with it. */
function names(item: string, device: string): boolean {
  return item
    .split("/")
    .some((part) => `-${part}-`.startsWith(`-${device}-`) || `-${part}-`.endsWith(`-${device}-`));
}
