import type { Resource } from "@sowuu/sdk";
import { expect, test } from "vite-plus/test";
import { hasAnswers } from "../src/agent.ts";

test("an answer is lost: the status says done, and nobody has looked at one of them", () => {
  // Two devices can leave this behind when they meet again.
  const files = ["index.md", "next.md", "answers/one.md", "answers/two.md"];
  const handled = (...answers: string[]) =>
    hasAnswers({
      meta: { status: "done", handled: { answers } },
      files: files.map((path) => ({ path })),
    } as unknown as Resource);
  expect(handled("answers/one.md")).toBe(true);
  expect(handled("answers/one.md", "answers/two.md")).toBe(false);
});
