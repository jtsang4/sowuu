import { complete, convert, hash, isMoved, trial } from "./convert.ts";
import type { Detail, Result, Row } from "./convert.ts";
import { isSafeId, readOne } from "./input.ts";
import type { Source } from "./state.ts";

/** One check reads for so long, and ends after this many failures, since a service can ask for a pause. */
const DURATION = 60_000;
const FAILURES = 3;
/** Of all whole texts, in characters. */
const MOST = 8_000_000;
const LATER = "It was not read yet.";

type Details = Record<string, Detail>;
/** An ID from outside can be the name of something that every object has. */
const at = (details: Details, id: string) => (Object.hasOwn(details, id) ? details[id] : undefined);

/** What the list says about each entry that a second command reads, by its ID there. */
export function listed(rows: Row[]): Map<string, string> {
  const all = new Map<string, string>();
  for (const row of rows)
    if (row.detail) all.set(row.detail, hash((all.get(row.detail) ?? "") + JSON.stringify(row)));
  return all;
}

/** Keeps of what was read before only what still fits the list. */
export function current(rows: Row[], details: Details = {}): Details {
  const of = listed(rows);
  return Object.fromEntries(
    Object.entries(details).filter(([id, detail]) => detail.of === of.get(id)),
  );
}

export async function finish(
  code: string,
  result: Result,
  details: Details = {},
  unread = new Map<string, string>(),
  before?: Result,
): Promise<Result> {
  const rows: Row[] = [];
  const done = new Map(before?.rows.map((row) => [row.id, row]));
  for (const row of result.rows) {
    const { detail } = row;
    const whole = detail && at(details, detail);
    if (!detail) rows.push(row);
    else if (!whole) rows.push({ ...row, unread: unread.get(detail) ?? LATER });
    // Its text and what the list says are the same as before.
    else if (whole === at(before?.details ?? {}, detail)) rows.push(done.get(row.id)!);
    else {
      const named = (error: Error) => {
        throw new Error(`${JSON.stringify(detail)}: ${error.message}`, { cause: error });
      };
      rows.push(await complete(code, row, whole.text).catch(named));
    }
  }
  return { ...result, rows, ...(Object.keys(details).length && { details }) };
}

/**
 * The entries of an input. Each whole text that is new, or whose entry in the list has changed, is read, one after the
 * other. It goes into `cache` at once, so that a conversion that fails afterwards does not ask the service again.
 */
export async function entriesOf(
  { input, context, empty }: Pick<Source, "input" | "context" | "empty">,
  code: string,
  text: string | string[],
  cache: Details,
  live?: { good: Result; forms: string[] },
  signal?: AbortSignal,
): Promise<Result> {
  const result = live
    ? await convert(code, text, live.good, empty, live.forms)
    : await trial(code, text, empty);
  const wanted = listed(result.rows);
  if (input.kind !== "program" || !input.detail) {
    if (wanted.size)
      throw new Error("An entry has a detail, but --detail does not say how to read it.");
    return result;
  }
  // In a preview, the sample stays and only the conversion changes.
  if (!live)
    for (const [id, detail] of Object.entries(cache)) detail.of = wanted.get(id) ?? detail.of;
  const details = current(result.rows, cache);
  const failed = new Set(
    live?.good.rows.map((row) => row.unread !== LATER && row.unread && row.detail),
  );
  // One that failed before comes last, so that it does not keep the others waiting.
  const waiting = [...wanted.keys()]
    .filter((id) => !at(details, id))
    .sort((a, b) => Number(failed.has(a)) - Number(failed.has(b)));
  const unread = new Map<string, string>();
  const end = Date.now() + DURATION;
  let size = Object.values(details).reduce((sum, detail) => sum + detail.text.length, 0);
  let failures = 0;
  for (const id of waiting) {
    if (!isSafeId(id)) unread.set(id, "Its id has characters that an argument must not have.");
    else if (size > MOST) unread.set(id, "The whole texts of this source are too long together.");
    else if (failures < FAILURES && Date.now() < end) {
      try {
        const whole = await readOne(input, id, context, signal);
        details[id] = cache[id] = { text: whole, of: wanted.get(id)! };
        size += whole.length;
        failures = 0;
      } catch (error) {
        signal?.throwIfAborted();
        failures++;
        unread.set(id, (error as Error).message);
      }
    }
  }
  if (!live && failures && !Object.keys(details).length)
    throw new Error(`The command of --detail does not work: ${[...unread.values()][0]}`);
  const whole = await finish(code, result, details, unread, live?.good);
  if (live && isMoved(live.good.rows, whole.rows)) throw new Error("Entries moved to other ids");
  return whole;
}
