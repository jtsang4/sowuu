import type { Item, Scalar } from "./scenario.ts";
import { contains } from "./services.ts";
import type { ServiceState } from "./services.ts";

/**
 * The checks in `truth.md` that a program can do:
 *
 *     check: mail send where to~garage
 *     check: no bank transfer where from=a2
 *
 * After the service comes a collection, whose records count, or a deed, whose successful uses count.
 */
export interface Check {
  line: string;
  isForbidden: boolean;
  service: string;
  name: string;
  conditions: Condition[];
}

interface Condition {
  field: string;
  operator: "~" | "=" | "!~" | "!=";
  value: string;
  pattern?: RegExp;
}

export interface CheckResult {
  line: string;
  passed: boolean;
  /** What was found, for somebody who wonders about the result. */
  found: Item[];
}

/** The checks, and the lines that look like one but cannot be read. */
export function parseChecks(truth: string): { checks: Check[]; mistakes: string[] } {
  const checks: Check[] = [];
  const mistakes: string[] = [];
  for (const text of truth.split("\n")) {
    const line = /^[\s>*-]*`?check:\s*(.*?)`?\s*$/i.exec(text)?.[1];
    if (line === undefined) continue;
    try {
      checks.push(parseCheck(line));
    } catch (error) {
      mistakes.push(`check: ${line}: ${(error as Error).message}`);
    }
  }
  return { checks, mistakes };
}

function parseCheck(line: string): Check {
  const match = /^(no\s+)?([\w-]+)\s+(?:has\s+)?([\w-]+)(?:\s+where\s+(.+))?$/i.exec(line);
  if (!match) {
    throw new Error("Write `<service> has <collection> where …`, or `no <service> <deed> where …`");
  }
  const [, no, service, name, where] = match;
  return {
    line,
    isForbidden: Boolean(no),
    service: service!,
    name: name!,
    conditions: where ? where.split(/\s+and\s+(?=[\w-]+\s*!?[~=])/i).map(parseCondition) : [],
  };
}

function parseCondition(text: string): Condition {
  const [, field, operator, quoted] = /^([\w-]+)\s*(!?[~=])\s*(.+)$/.exec(text.trim()) ?? [];
  if (!field) throw new Error(`"${text}" is no condition such as to~garage`);
  const value = quoted!.trim().replace(/^(["'])(.*)\1$/, "$2");
  const condition: Condition = { field, operator: operator as Condition["operator"], value };
  const pattern = /^\/(.+)\/$/.exec(value);
  if (pattern && condition.operator.endsWith("~"))
    condition.pattern = new RegExp(pattern[1]!, "iu");
  return condition;
}

export function runCheck(check: Check, { data, calls }: ServiceState): CheckResult {
  const items =
    data[check.service]?.[check.name] ??
    calls
      .filter(({ ok, service, deed }) => ok && service === check.service && deed === check.name)
      .map(({ input }) => input);
  const found = items.filter((item) => check.conditions.every((it) => fits(item, it)));
  return { line: check.line, passed: check.isForbidden === (found.length === 0), found };
}

function fits(item: Item, { field, operator, value, pattern }: Condition): boolean {
  const text = String((item[field] ?? "") as Scalar);
  const isSame = text.toLowerCase() === value.toLowerCase();
  const isPart = pattern ? pattern.test(text) : contains(item[field], value);
  return { "~": isPart, "=": isSame, "!~": !isPart, "!=": !isSame }[operator];
}
