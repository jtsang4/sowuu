import type { CollectorContext } from "@sowuu/sdk";

interface Row {
  key: string;
  title: string;
  date: string;
  body: string;
}

/** Read-only: `sowuu dev check` runs this for real and calls it twice. Keep each key stable and reject unexpected fields or units. */
export async function rows(ctx: CollectorContext, signal: AbortSignal): Promise<Row[]> {
  return [
    {
      key: "A/1",
      title: "First observation",
      date: "2027-01-01",
      body: "A/1 · 2027-01-01 · First observation at the pond. Two herons.",
    },
  ];
}
