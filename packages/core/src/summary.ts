import type { Setting, Values } from "@sowuu/sdk";

/** One line in the list of sources and `sowuu auto ls`. */
export const MAX_SUMMARY = 200;
const CONTROL = /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u;
const clean = (text: string) =>
  text.replace(new RegExp(CONTROL, "gu"), " ").replace(/\s+/g, " ").trim();
const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

/** What a subscription does, before translation: a sentence of its source and what belongs into the braces. */
export interface Summary {
  text: string;
  values: Record<string, string[]>;
  /** Parameters whose values come from fixed `options` and may be translated. */
  options?: string[];
}

/** The parameters that a sentence of `summary` names. */
export const namesIn = (sentence: string): string[] =>
  [...sentence.matchAll(/\{(\w+)\}/g)].map(([, name]) => name!);

/** Rejects malformed, multi-line, overlong, unknown or per-device summary templates at load time. */
export function checkSummary(
  id: string,
  summary: unknown,
  params: Record<string, Setting> = {},
  notifies = false,
): void {
  if (summary === undefined) return;
  if (notifies) throw new Error(`Notifier "${id}" cannot set "summary"`);
  if (!Array.isArray(summary) || summary.some((s) => typeof s !== "string"))
    throw new Error(`The summary of source "${id}" must be a list of sentences`);
  for (const sentence of summary) {
    if (!sentence.trim() || CONTROL.test(sentence))
      throw new Error(`The summary of source "${id}" must contain single-line sentences`);
    if (sentence.length > MAX_SUMMARY)
      throw new Error(`A sentence in the summary of source "${id}" is too long`);
    for (const name of namesIn(sentence)) {
      if (!Object.hasOwn(params, name))
        throw new Error(`The summary of source "${id}" names "${name}", which is no parameter`);
      if (params[name]?.perDevice)
        throw new Error(`The summary of source "${id}" cannot name per-device parameter "${name}"`);
    }
  }
}

const canonical = (value: string, options?: readonly string[]) =>
  options?.find((option) => option.toLowerCase() === value.toLowerCase()) ?? value;

/** The first sentence whose parameters all have a value. `show` gives a value as people know it. */
export function summaryOf(
  sentences: readonly string[] = [],
  params: Values,
  show: (value: string) => string,
  fields: Record<string, Setting> = {},
): Summary | null {
  if (!Array.isArray(sentences)) return null;
  const shown = (name: string) => {
    if (!Object.hasOwn(params, name)) return [];
    const options = Object.hasOwn(fields, name) ? fields[name]?.options : undefined;
    return [params[name] ?? []].flat().flatMap((value) => {
      if (value === null || value === undefined) return [];
      const text =
        typeof value === "string"
          ? canonical(clean(show(value)), options)
          : clean(JSON.stringify(value) ?? "");
      return text ? [text] : [];
    });
  };
  const found = sentences.find(
    (sentence) =>
      typeof sentence === "string" &&
      clean(sentence) !== "" &&
      namesIn(sentence).every((name) => shown(name).length > 0),
  );
  if (found === undefined) return null;
  const text = clean(found);
  const names = namesIn(text);
  const options = [
    ...new Set(
      names.filter((name) => Object.hasOwn(fields, name) && fields[name]?.options?.length),
    ),
  ];
  return {
    text,
    values: Object.fromEntries(names.map((name) => [name, shown(name)])),
    ...(options.length > 0 && { options }),
  };
}

/** As one sentence. `t` translates the sentence and values from fixed `options`, leaving user texts literal. */
export function sentenceOf(
  { text, values, options = [] }: Summary,
  t: (text: string, values?: Record<string, string>) => string,
): string {
  const translatable = new Set(options);
  const rendered = t(
    text,
    Object.fromEntries(
      Object.entries(values).map(([name, list]) => [
        name,
        list.map((v) => (translatable.has(name) ? t(v) : v)).join(t(", ")),
      ]),
    ),
  );
  return clip(clean(rendered), MAX_SUMMARY);
}

/** For a program that speaks only English. */
export const inEnglish = (text: string, values: Record<string, string> = {}): string =>
  text.replace(/\{(\w+)\}/g, (whole, name: string) => values[name] ?? whole);
