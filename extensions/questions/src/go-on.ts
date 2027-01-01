import type { SourceOfWork } from "@sowuu/sdk";

/** The source that goes on from an answer, and only on the computer where the question was asked. */
export const GO_ON: SourceOfWork = {
  id: "go-on",
  when: [{ status: ["agreed"] }, { status: ["answered"], hasNext: [true] }],
  device: "device",
};
