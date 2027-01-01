import { convert, listTargets, trial } from "./convert.ts";
import type { Result, Row } from "./convert.ts";
import { isMultiProgram, readDetail } from "./input.ts";
import type { Input } from "./input.ts";
import type { DetailEntry } from "./state.ts";

const MAX_DETAILS = 200;
const CONCURRENCY = 4;

export class DetailConversionError extends Error {
  readonly details: Record<string, string>;
  constructor(message: string, details: Record<string, string>, cause: unknown) {
    super(message, { cause });
    this.details = details;
  }
}

export interface Resolved {
  result: Result;
  cache: Record<string, DetailEntry>;
  details: Record<string, string>;
  detailErrors: Record<string, string>;
}

/**
 * Runs conversion, fetching `--detail` only for new, changed or previously-failed ids.
 * Any entry whose second command failed is recorded in `detailErrors` so it is never stored as silent cut text.
 */
export async function resolveSource({
  code,
  text,
  input,
  context,
  allowEmpty,
  previous,
  known,
  cache = {},
  isPreview,
  signal,
}: {
  code: string;
  text: string;
  input: Input;
  context: string;
  allowEmpty: boolean;
  previous?: Result;
  known?: string[];
  cache?: Record<string, DetailEntry>;
  isPreview: boolean;
  signal?: AbortSignal;
}): Promise<Resolved> {
  const multi = isMultiProgram(input);
  if (input.kind !== "program" || !input.detail) {
    const result = isPreview
      ? await trial(code, text, allowEmpty, { multi })
      : await convert(code, text, previous, allowEmpty, known, { multi });
    return { result, cache: {}, details: {}, detailErrors: {} };
  }

  const detailSpec = input.detail;
  const targets = await listTargets(code, text, allowEmpty, multi);
  const nextCache: Record<string, DetailEntry> = {};
  const details: Record<string, string> = {};
  const detailErrors: Record<string, string> = {};
  const toFetch: { rowId: string; targetId: string; sig: string }[] = [];

  for (const target of targets) {
    const prev = cache[target.targetId];
    if (prev && prev.sig === target.sig && prev.error === undefined && prev.text !== undefined) {
      nextCache[target.targetId] = prev;
      details[target.targetId] = prev.text;
    } else if (toFetch.length < MAX_DETAILS) {
      toFetch.push(target);
    } else {
      const reason = `Exceeded ${MAX_DETAILS} detail reads in one check.`;
      nextCache[target.targetId] = { sig: target.sig, error: reason };
      detailErrors[target.rowId] = reason;
    }
  }

  // Deduplicate identical targetIds in the same poll while preserving per-row error attribution.
  const uniqueIds = [...new Set(toFetch.map((t) => t.targetId))];
  const fetched = new Map<string, { text?: string; error?: string }>();
  let cursor = 0;
  const workers = Array.from({ length: Math.min(CONCURRENCY, uniqueIds.length) }, async () => {
    while (cursor < uniqueIds.length) {
      signal?.throwIfAborted();
      const targetId = uniqueIds[cursor++]!;
      try {
        const body = await readDetail(detailSpec, targetId, context, signal);
        fetched.set(targetId, { text: body });
      } catch (error) {
        if (signal?.aborted) throw error;
        const message = (error as Error).message || "detail command failed";
        fetched.set(targetId, { error: message.slice(0, 200) });
      }
    }
  });
  await Promise.all(workers);

  let failedCount = 0;
  let firstError = "";
  for (const target of toFetch) {
    const outcome = fetched.get(target.targetId)!;
    if (outcome.text !== undefined) {
      nextCache[target.targetId] = { sig: target.sig, text: outcome.text };
      details[target.targetId] = outcome.text;
    } else {
      const reason = outcome.error ?? "detail command failed";
      nextCache[target.targetId] = { sig: target.sig, error: reason };
      detailErrors[target.rowId] = reason;
      failedCount++;
      if (!firstError) firstError = reason;
    }
  }

  if (isPreview && toFetch.length > 0 && failedCount === toFetch.length) {
    throw new Error(`Detail command failed for all entries: ${firstError}`);
  }

  let result: Result;
  try {
    result = isPreview
      ? await trial(code, text, allowEmpty, { details, multi })
      : await convert(code, text, previous, allowEmpty, known, { details, multi });
  } catch (error) {
    if (Object.keys(details).length > 0) {
      throw new DetailConversionError((error as Error).message, details, error);
    }
    throw error;
  }
  return { result, cache: nextCache, details, detailErrors };
}

/** Formats the stored body, visibly marking any entry whose `--detail` command failed. */
export function formatEntryBody(name: string, row: Row, detailError?: string): string {
  const header = `External material · ${name} · Reference ${row.id}`;
  if (!detailError) return `${header}\n\n${row.body}`;
  return `${header}\n\n[Incomplete: could not read full entry (${detailError}). Only the summary is shown below.]\n\n${row.body}`;
}
