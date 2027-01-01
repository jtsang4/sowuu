import type { Json, Resource, Values } from "@sowuu/sdk";
import { expect, test } from "vite-plus/test";
import { hasAnswers } from "../src/agent.ts";
import { agree, beginStep } from "../src/changes.ts";
import { codeOf } from "../src/question.ts";

// What two devices can leave behind when they meet again. With real devices, other protections come first.
const step = { words: "Send a mail", text: "Hello Jo" };
const shown = {
  title: "Shall I write to Jo?",
  text: "",
  asked: { otherwise: "Nothing is sent.", step },
};
async function questionWith(meta: Values, ...files: string[]): Promise<Resource> {
  const asked = { ...shown.asked, by: "tester", code: await codeOf(shown) } as unknown as Json;
  return {
    uri: "sowuu://personal/question/a",
    title: shown.title,
    body: "",
    revision: "now",
    meta: { status: "open", consent: "asked", asked, ...meta },
    files: files.map((path) => ({ path })),
  } as unknown as Resource;
}
const begin = (resource: Resource) =>
  beginStep({ id: "w", device: "laptop" }, "now").run({ resource, input: {}, actor: "tester" });

test('done after "wait": an answer lies beside an agreement that did not know of it', async () => {
  const open = await questionWith({}, "index.md", "answers/before.md");
  const { set } = await agree.run({ resource: open, input: {}, actor: "tester", seen: "now" });
  await expect(
    begin(await questionWith(set!, "index.md", "answers/before.md", "answers/after.md")),
  ).rejects.toThrow("an answer after the agreement");
  const begun = await begin(await questionWith(set!, "index.md", "answers/before.md"));
  expect(begun.set).toMatchObject({ status: "doing" });
});

test("an answer is lost: the status says done, and nobody has looked at one of them", async () => {
  const files = ["index.md", "next.md", "answers/one.md", "answers/two.md"];
  const handled = (...answers: string[]) =>
    questionWith({ status: "done", handled: { answers } }, ...files);
  expect(hasAnswers(await handled("answers/one.md"))).toBe(true);
  expect(hasAnswers(await handled("answers/one.md", "answers/two.md"))).toBe(false);
});
