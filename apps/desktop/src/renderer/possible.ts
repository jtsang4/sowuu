import { matches } from "@sowuu/core/dates";
import type { ActionDefinition, Values } from "@sowuu/sdk";

/** What makes sense in the present state. A field that is not set rules nothing out. */
export const possible = <A extends Pick<ActionDefinition, "when">>(
  actions: Record<string, A>,
  meta: Values,
  drawn: readonly string[] = [],
): [name: string, action: A][] =>
  Object.entries(actions).filter(
    ([name, { when = {} }]) => !drawn.includes(name) && matches(meta, when),
  );

/** A type can refine a broader one. Registration order does not decide what a person sees. */
export function forType<T>(
  name: string,
  choices: T[] | undefined,
  id: (choice: T) => string,
): T | undefined {
  return choices
    ?.filter((choice) => name === id(choice) || name.startsWith(`${id(choice)}/`))
    .sort((a, b) => id(b).length - id(a).length)[0];
}
