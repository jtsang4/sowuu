import type { Values } from "@sowuu/sdk";

/** What a subscription does, before translation: a sentence of its source and what belongs into the braces. */
export interface Summary {
  text: string;
  values: Record<string, string[]>;
}

/** The parameters that a sentence of `summary` names. */
export const namesIn = (sentence: string): string[] =>
  [...sentence.matchAll(/\{(\w+)\}/g)].map(([, name]) => name!);

/** The first sentence whose parameters all have a value. `show` gives a value as people know it. */
export function summaryOf(
  sentences: readonly string[] = [],
  params: Values,
  show: (value: string) => string,
): Summary | null {
  const shown = (name: string) =>
    [params[name] ?? []]
      .flat()
      .map((value) => (typeof value === "string" ? show(value) : JSON.stringify(value)));
  const text = sentences.find((sentence) =>
    namesIn(sentence).every((name) => shown(name).join("")),
  );
  if (text === undefined) return null;
  return { text, values: Object.fromEntries(namesIn(text).map((name) => [name, shown(name)])) };
}

/** As one sentence. `t` translates it and each word of a list, such as the days of the week. */
export const sentenceOf = (
  { text, values }: Summary,
  t: (text: string, values?: Record<string, string>) => string,
): string =>
  t(
    text,
    Object.fromEntries(
      Object.entries(values).map(([name, list]) => [name, list.map((v) => t(v)).join(t(", "))]),
    ),
  );

/** For a program that speaks only English. */
export const inEnglish = (text: string, values: Record<string, string> = {}): string =>
  text.replace(/\{(\w+)\}/g, (whole, name: string) => values[name] ?? whole);
