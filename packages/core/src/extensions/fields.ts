import type { Field, Fields, Json, Values } from "@sowuu/sdk";
import { isResourcePath, isWithin, linkPath, URI_PREFIX, uriOf } from "../names.ts";

/** Checks input against its description, fills in defaults and rejects unknown names. */
export function validate(fields: Fields, input: Values): Values {
  rejectUnknown(fields, input);
  const result: Values = {};
  for (const [name, field] of Object.entries(fields)) {
    const value = input[name] ?? field.default;
    if (value === undefined || value === null || value === "") {
      if (field.required) throw new Error(`"${name}" is required`);
      // An explicit null clears an optional field.
      if (input[name] === null) result[name] = null;
      continue;
    }
    result[name] = check(name, field, value);
  }
  return result;
}

/**
 * The values after some of them changed. Those that `present` still has from another version of the
 * extension are left out, and an empty value goes back to its default.
 */
export function amend(fields: Fields, present: Values, change: Values): Values {
  const kept = Object.entries(present).filter(([name, value]) => {
    if (!Object.hasOwn(fields, name) || value === null || value === "") return false;
    try {
      check(name, fields[name]!, value);
      return true;
    } catch {
      return false;
    }
  });
  const given = Object.entries(change).map(([name, value]) => [name, value === "" ? null : value]);
  const all = validate(fields, { ...Object.fromEntries(kept), ...Object.fromEntries(given) });
  return Object.fromEntries(Object.entries(all).filter(([, value]) => value !== null));
}

/**
 * Checks single values and nothing about the others. An empty one becomes `null`, which is possible
 * only if the field can do without a value.
 */
export function checkChange(fields: Fields, change: Values): Values {
  rejectUnknown(fields, change);
  return Object.fromEntries(
    Object.entries(change).map(([name, value]) => {
      const field = fields[name] as Field;
      if (value !== null && value !== "") return [name, check(name, field, value)];
      if (field.required && field.default === undefined) throw new Error(`"${name}" is required`);
      return [name, null];
    }),
  );
}

export function rejectUnknown(fields: Fields, input: Values): void {
  const unknown = Object.keys(input).filter((name) => !Object.hasOwn(fields, name));
  if (unknown.length === 0) return;
  const known = Object.keys(fields).join(", ") || "none";
  throw new Error(`Unknown input: ${unknown.join(", ")}. Accepted: ${known}`);
}

/** Converts a value to the type of its field, or says what is wrong with it. */
export function check(name: string, field: Field, value: Json): Json {
  const fail = (expected: string): never => {
    throw new Error(`"${name}" must be ${expected}`);
  };
  switch (field.type) {
    case "string":
    case "text":
      return typeof value === "string" ? value : fail("text");
    case "number": {
      const number = typeof value === "string" ? Number(value) : value;
      return typeof number === "number" && Number.isFinite(number) ? number : fail("a number");
    }
    case "boolean":
      if (value === "true" || value === "false") return value === "true";
      return typeof value === "boolean" ? value : fail("true or false");
    case "enum":
      return field.options?.includes(value as string)
        ? value
        : fail(`one of ${field.options?.join(", ")}`);
    case "list": {
      const list = typeof value === "string" ? value.split(",").map((v) => v.trim()) : value;
      if (!Array.isArray(list) || !list.every((v) => typeof v === "string"))
        return fail("a list of texts");
      if (!field.options?.length) return list;
      const byLower = new Map(field.options.map((option) => [option.toLowerCase(), option]));
      const chosen = list.map((item) => byLower.get(item.toLowerCase()));
      return chosen.every((item) => item !== undefined)
        ? chosen
        : fail(`a list of ${field.options.join(", ")}`);
    }
    case "resource": {
      const { of = "" } = field;
      const example = uriOf(`personal/${of || "note"}/k3f9x2`);
      const raw = typeof value === "string" ? value.trim() : "";
      const path = raw.startsWith(URI_PREFIX) ? (linkPath(raw) ?? "") : raw.normalize();
      const isRight = isResourcePath(path) && isWithin(path.split("/").slice(1).join("/"), of);
      return isRight ? uriOf(path) : fail(`an address, such as ${example}`);
    }
  }
}
