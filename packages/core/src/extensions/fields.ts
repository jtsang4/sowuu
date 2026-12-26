import type { Field, Fields, Json, Values } from "@sowuu/sdk";

/** Checks input against its description, fills in defaults and rejects unknown names. */
export function validate(fields: Fields, input: Values): Values {
  const unknown = Object.keys(input).filter((name) => !(name in fields));
  if (unknown.length > 0) {
    const known = Object.keys(fields).join(", ") || "none";
    throw new Error(`Unknown input: ${unknown.join(", ")}. Accepted: ${known}`);
  }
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

function check(name: string, field: Field, value: Json): Json {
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
      return Array.isArray(list) && list.every((v) => typeof v === "string")
        ? list
        : fail("a list of texts");
    }
  }
}
