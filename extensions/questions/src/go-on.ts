import type { Json, SourceOfWork } from "@sowuu/sdk";

/** What the person has decided, and somebody still has to do. */
export const DECIDED: Record<string, readonly Json[]>[] = [
  { status: ["agreed"] },
  { status: ["answered"], hasNext: [true] },
];

/** The source that goes on from an answer, and only on the computer where the question was asked. */
export const GO_ON: SourceOfWork = { id: "go-on", when: DECIDED, device: "device" };
