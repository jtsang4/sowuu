import type { ActionDefinition, Values } from "@sowuu/sdk";

/** What makes sense in the present state. A field that is not set rules nothing out. */
export const possible = <A extends Pick<ActionDefinition, "when">>(
  actions: Record<string, A>,
  meta: Values,
): [name: string, action: A][] =>
  Object.entries(actions).filter(([, { when = {} }]) =>
    Object.entries(when).every(([field, values]) => {
      const value = meta[field];
      return value === undefined || values.includes(value);
    }),
  );
