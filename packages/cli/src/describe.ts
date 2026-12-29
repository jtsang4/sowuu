import type { Field, Fields } from "@sowuu/sdk";
import type { Client } from "@sowuu/core/ipc";

export type Types = Awaited<ReturnType<Client["types"]>>;
export type Skills = Awaited<ReturnType<Client["skills"]>>;

/** Lines in columns, without spaces at the end. */
function table(rows: string[][]): string[] {
  const widths = rows.reduce<number[]>(
    (all, row) => row.map((cell, i) => Math.max(all[i] ?? 0, cell.length)),
    [],
  );
  return rows.map((row) =>
    row
      .map((cell, i) => cell.padEnd(i < row.length - 1 ? widths[i]! + 2 : 0))
      .join("")
      .trimEnd(),
  );
}

const kindOf = ({ type, options }: Field) => (options ? options.join("|") : type);
const shown = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));

/** One line for each input. A star marks what is required. */
export function describeFields(fields: Fields, prefix = ""): string[] {
  return table(
    Object.entries(fields).map(([name, field]) => {
      const about = [
        field.description ?? field.label ?? "",
        field.default === undefined ? "" : `(default: ${shown(field.default)})`,
      ];
      return [
        `${prefix}${name}${field.required ? "*" : ""}`,
        kindOf(field),
        about.filter(Boolean).join(" "),
      ];
    }),
  );
}

/** One line for each action: `  create  title*, project`. A star marks required input. */
export function describeTypes(types: Types): string {
  const inputs = (fields: Fields = {}) =>
    Object.entries(fields)
      .map(([name, { required }]) => `${name}${required ? "*" : ""}`)
      .join(", ");
  return types
    .flatMap((type) => [
      heading(type),
      ...table([
        ...(type.create ? [["  create", inputs(type.create.input), "Create one"]] : []),
        ...Object.entries(type.actions).map(([name, { input, title, description }]) => [
          `  ${name}`,
          inputs(input),
          description ?? title,
        ]),
      ]),
    ])
    .join("\n");
}

const heading = ({ id, title, description }: Types[number]) =>
  `${id}  ${title}${description ? `. ${description}` : ""}`;

/** Everything that somebody needs to know before they use the actions of one type. */
export function describeType(type: Types[number]): string {
  const indented = (fields: Fields = {}) => describeFields(fields).map((line) => `    ${line}`);
  const sentence = (text: string) => text.replace(/\.?$/, ".");
  const actions = Object.entries(type.actions).flatMap(([name, action]) => {
    const about = action.description ? `${action.title}. ${action.description}` : action.title;
    const when = Object.entries(action.when ?? {}).map(
      ([field, values]) => `Only while ${field} is ${values.map(shown).join(" or ")}.`,
    );
    return [`  ${name}  ${[sentence(about), ...when].join(" ")}`, ...indented(action.input)];
  });
  const create = type.create
    ? [`  create  Makes a new one. The target is ${type.id}.`, ...indented(type.create.input)]
    : [];
  const lines = [...create, ...actions];
  return [heading(type), ...(lines.length > 0 ? lines : ["  It has no actions."])].join("\n");
}

/** The type of a target: its ID, or the address of a resource. */
export function typeOfTarget(types: Types, target: string): Types[number] {
  const path = target.replace(/^sowuu:\/\//, "").replace(/\/+$/, "");
  const inSpace = path.split("/").slice(1).join("/");
  // An address begins with the space, and that can have the name of a type.
  const paths = target.startsWith("sowuu://") ? [inSpace] : [path, inSpace];
  const found = types
    .filter(({ id }) => paths.some((p) => p === id || p.startsWith(`${id}/`)))
    .sort((a, b) => b.id.length - a.id.length)[0];
  if (found) return found;
  throw new Error(`No type for "${target}". Known: ${types.map((t) => t.id).join(", ")}`);
}
