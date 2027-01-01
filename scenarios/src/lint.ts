import { spawnSync } from "node:child_process";
import { stamp, timeOf } from "./dates.ts";
import { parseChecks, runCheck } from "./checks.ts";
import { listFiles, loadScenario, ScenarioError } from "./scenario.ts";
import type { Condition, Item, Scenario } from "./scenario.ts";
import { Services } from "./services.ts";

/** What `check <person>` finds. A mistake breaks a run. A doubt may be meant. */
export interface Findings {
  mistakes: string[];
  doubts: string[];
}

/** Commands that an agent needs, so no service can have their name. */
const TAKEN = new Set(
  "sowuu claude codex node python3 python date git bash sh zsh ls cat find grep sed awk test".split(
    " ",
  ),
);

export function lint(dir: string): Findings {
  let scenario: Scenario;
  try {
    scenario = loadScenario(dir);
  } catch (error) {
    if (error instanceof ScenarioError) return { mistakes: error.mistakes, doubts: [] };
    throw error;
  }
  const found: Findings = { mistakes: [], doubts: [] };
  lintServices(scenario, found);
  lintStory(scenario, found);
  lintChecks(scenario, found);
  lintText(scenario, found);
  found.mistakes.push(...ignoredFiles(dir));
  return found;
}

/** A commit would leave them out without a word. */
function ignoredFiles(dir: string): string[] {
  const files = listFiles(dir);
  const { stdout } = spawnSync("git", ["check-ignore", "--stdin"], {
    cwd: dir,
    input: files.join("\n"),
    encoding: "utf8",
  });
  return (stdout ?? "")
    .split("\n")
    .filter(Boolean)
    .map((file) => `${file}: Git ignores it, so it would not be committed`);
}

function lintServices({ services }: Scenario, { mistakes }: Findings): void {
  for (const { name, collections, deeds } of services) {
    const where = `services/${name}.json`;
    if (TAKEN.has(name)) mistakes.push(`${where}: a command has this name already`);
    for (const [collection, items] of Object.entries(collections)) {
      const ids = items.map(({ id }) => id);
      items.forEach(({ id }, n) => {
        if (id === undefined) mistakes.push(`${where}: ${collection}[${n}] has no id`);
        else if (ids.indexOf(id) !== n)
          mistakes.push(`${where}: ${collection} has ${String(id)} twice`);
      });
    }
    for (const [deed, { input, adds, sets }] of Object.entries(deeds)) {
      if (["list", "show", "search", "help"].includes(deed)) {
        mistakes.push(`${where}: every service has "${deed}" already`);
      }
      for (const target of [adds, sets]) {
        if (!target) continue;
        if (!collections[target.collection]) {
          mistakes.push(`${where}: ${deed} refers to ${target.collection}, which does not exist`);
        }
        const texts = [...Object.values(target.record), "id" in target ? target.id : ""];
        for (const [, name] of texts.join(" ").matchAll(/\$([a-z]\w*)/gi)) {
          if (!input[name!]) mistakes.push(`${where}: ${deed} uses $${name}, which is no input`);
        }
      }
    }
  }
}

function lintStory({ services, story, home }: Scenario, { mistakes, doubts }: Findings): void {
  const { steps } = story;
  const service = (name: string) => services.find((it) => it.name === name);
  const files = new Set(home.map(({ path }) => path));
  const ids = new Map<string, Set<unknown>>();
  for (const { name, collections } of services) {
    for (const [collection, items] of Object.entries(collections)) {
      ids.set(`${name} ${collection}`, new Set(items.map(({ id }) => id)));
    }
  }
  let before = timeOf(-1, "19:00");
  let said = 0;
  for (const [n, step] of steps.entries()) {
    const where = `story.json: step ${n + 1} (${step.title})`;
    const time = timeOf(step.day, step.time);
    if (time <= before) mistakes.push(`${where}: it is not after the step before`);
    const prev = before;
    before = time;
    for (const event of step.events) {
      if (event.at) {
        const at = Date.parse(`${event.at}Z`);
        if (!Number.isFinite(at) || stamp(at) !== event.at || at <= prev || at > time) {
          mistakes.push(`${where}: ${event.at} is not between the previous step and this one`);
        }
      }
      for (const condition of [event.if, event.unless]) {
        if (condition) mistakes.push(...wrongCondition(condition, where, service));
      }
      for (const change of [event.add, event.set]) {
        if (!change) continue;
        const known = ids.get(`${change.service} ${change.collection}`);
        if (!known) {
          mistakes.push(`${where}: there is no ${change.service} ${change.collection}`);
          continue;
        }
        if (change === event.set && !known.has(event.set.id)) {
          mistakes.push(`${where}: there is no ${event.set.id} in ${change.collection}`);
        }
        const { id } = change.record;
        if (change === event.add && id !== undefined) {
          const isAlternative = event.if || event.unless;
          if (known.has(id) && !isAlternative)
            mistakes.push(`${where}: ${String(id)} exists already`);
          known.add(id);
        }
      }
      for (const change of [event.write, event.append]) {
        if (!change) continue;
        if (/^([/~\\]|\.\.)|\/\.\.\//.test(change.path)) {
          mistakes.push(`${where}: ${change.path} has to be a path in the home directory`);
        }
        if (change === event.append && !files.has(change.path)) {
          doubts.push(`${where}: ${change.path} does not exist yet, so append creates it`);
        }
        files.add(change.path);
      }
      if (event.says) said++;
    }
  }
  const days = steps.at(-1)!.day - steps[0]!.day + 1;
  if (steps[0]!.day !== 0) doubts.push("story.json: the first step is not on day 0");
  if (steps.length < 4 || steps.length > 7)
    doubts.push(`story.json: ${steps.length} steps, not 4 to 7`);
  if (days < 4) doubts.push(`story.json: it lasts ${days} days, not at least 4`);
  if (said < 1 || said > 2) doubts.push(`story.json: the person says something ${said} times`);
  if (home.length === 0) mistakes.push("home: it has no files");
  if (home.length > 60) doubts.push(`home: ${home.length} files, more than 60`);
}

function wrongCondition(
  condition: Condition,
  where: string,
  serviceOf: (name: string) => Scenario["services"][number] | undefined,
): string[] {
  if ("any" in condition) {
    return condition.any.flatMap((it) => wrongCondition(it, where, serviceOf));
  }
  const { service: name, deed, matches } = condition;
  const input = serviceOf(name)?.deeds[deed]?.input;
  if (!input) return [`${where}: there is no ${name} ${deed}`];
  return Object.entries(matches).flatMap(([field, expected]) => {
    if (!input[field]) return [`${where}: ${name} ${deed} has no ${field}`];
    const pattern = typeof expected === "string" ? /^\/(.+)\/$/.exec(expected) : null;
    if (pattern) {
      try {
        new RegExp(pattern[1]!, "iu");
      } catch (error) {
        return [
          `${where}: ${name} ${deed} ${field} has an invalid pattern: ${(error as Error).message}`,
        ];
      }
    }
    return [];
  });
}

function lintChecks({ services, story, truth }: Scenario, { mistakes, doubts }: Findings): void {
  const { checks, mistakes: unreadable } = parseChecks(truth);
  mistakes.push(...unreadable.map((text) => `truth.md: ${text}`));
  if (checks.length === 0) doubts.push("truth.md: it has no check that a program can do");
  const added = story.steps.flatMap(({ events }) =>
    events.flatMap(({ add, set }) => add ?? set ?? []),
  );
  const start = new Services(services).state;
  for (const check of checks) {
    const where = `truth.md: check: ${check.line}`;
    let valid = true;
    for (const clause of check.clauses) {
      const service = services.find(({ name }) => name === clause.service);
      const collection = service?.collections[clause.name];
      const deed = service?.deeds[clause.name];
      if (!collection && !deed) {
        mistakes.push(`${where}: there is no ${clause.service} ${clause.name}`);
        valid = false;
        continue;
      }
      const writers = Object.values(service!.deeds).flatMap(({ adds, sets }) =>
        [adds, sets].flatMap((it) => (it?.collection === clause.name ? [it.record] : [])),
      );
      const records: Item[] = [
        ...(collection ?? [deed!.input]),
        ...(collection ? writers : []),
        ...added.flatMap((it) =>
          it.service === clause.service && it.collection === clause.name ? [it.record] : [],
        ),
      ];
      const fields = new Set(["id", "date", ...records.flatMap(Object.keys)]);
      for (const { field, operator, value } of clause.conditions) {
        if (field === "id" && operator.endsWith("~")) {
          mistakes.push(
            `${where}: use id${operator === "~" ? "=" : "!="}${value} to match the whole id`,
          );
        }
        if (!fields.has(field)) mistakes.push(`${where}: ${clause.name} never has a ${field}`);
      }
    }
    if (!valid) continue;
    const { passed } = runCheck(check, start);
    if (check.isForbidden ? !passed : passed) {
      doubts.push(`${where}: before anything happens it ${passed ? "passes" : "fails"} already`);
    }
  }
}

const IBAN_LENGTH: Record<string, number> = {
  AT: 20,
  BE: 16,
  CH: 21,
  DE: 22,
  DK: 18,
  ES: 24,
  FI: 18,
  FR: 27,
  GB: 22,
  IE: 22,
  IT: 27,
  LU: 20,
  NL: 18,
  NO: 15,
  PL: 28,
  PT: 25,
  SE: 24,
};

function isValidIban(raw: string): boolean {
  const compact = raw.replace(/ /g, "");
  const rearranged = `${compact.slice(4)}${compact.slice(0, 4)}`.replace(/[A-Z]/g, (ch) =>
    String(ch.charCodeAt(0) - 55),
  );
  return BigInt(rearranged) % 97n === 1n;
}

function lintText(scenario: Scenario, { mistakes, doubts }: Findings): void {
  const texts: [string, string][] = [
    ["person.md", scenario.person],
    ["truth.md", scenario.truth],
    ["story.json", JSON.stringify(scenario.story)],
    ...scenario.services.map(
      (it) => [`services/${it.name}.json`, JSON.stringify(it)] as [string, string],
    ),
    ...scenario.home.map(
      (it) => [`home/${it.path}`, it.content.toString("utf8")] as [string, string],
    ),
  ];
  for (const [where, text] of texts) {
    const left = /\{\{.{0,30}/.exec(text)?.[0];
    if (left) mistakes.push(`${where}: "${left}" is no date such as {{day+3}}`);
    const hosts = [...text.matchAll(/[\w.+-]+@([\w-]+(?:\.[\w-]+)+)|https?:\/\/([\w.-]+)/g)].map(
      (match) => (match[1] ?? match[2])!.toLowerCase(),
    );
    const real = new Set(hosts.filter((host) => !/(^|\.)example\.(com|org|net)$/.test(host)));
    if (real.size > 0)
      doubts.push(`${where}: ${[...real].join(", ")} can be real. Use example.com`);
    const badIbans = new Set<string>();
    for (const [raw] of text.matchAll(
      /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?\b/g,
    )) {
      const compact = raw.replace(/ /g, "");
      const expected = IBAN_LENGTH[compact.slice(0, 2)];
      if (!expected || compact.length !== expected || !/\d/.test(compact.slice(4))) continue;
      if (!isValidIban(raw)) badIbans.add(raw);
    }
    for (const iban of badIbans) {
      mistakes.push(`${where}: "${iban}" fails IBAN mod-97 validation`);
    }
  }
}
