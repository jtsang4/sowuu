import { defineScript } from "@sowuu/sdk/script";
import { doInWords, goOn, hasAnswers, reviseStep } from "../../src/agent.ts";
import { setMissing, troubleIn } from "../../src/changes.ts";
import { rootOf } from "../../src/places.ts";
import { SOON } from "../../src/program.ts";
import { isScript } from "../../src/question.ts";
import { begin, Later, missingFor, runScript, tidy } from "../../src/step.ts";

export default defineScript({
  description:
    "Does the step that the person agreed to, or gives their answer to a fresh agent, and notes what came of it. The source questions/go-on does the same by itself.",
  input: {
    question: {
      type: "resource",
      of: "question",
      required: true,
      description: "Path of the question",
    },
  },
  async run({ input: { question: uri }, resources, device, skillDir }) {
    const call = { resources, device, skillDir };
    const stopped = new AbortController();
    const stop = () => stopped.abort(new Error("Stopped"));
    for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(name, stop);
    if (process.env.SOWUU_WATCH_ANSWER === "1") {
      delete process.env.SOWUU_WATCH_ANSWER;
      process.stdin.once("end", stop).once("error", stop).resume();
    }
    await tidy(uri, call);
    const question = await resources.read(uri);
    if (stopped.signal.aborted) return;
    const missing = question && (await missingFor(question, rootOf(skillDir), device.slug));
    if (question && missing !== undefined && missing !== (question.meta.missing ?? null)) {
      await resources.update(uri, setMissing(missing));
      console.log(missing ? `${missing} is not here now.` : "It can be done here again.");
      return;
    }
    if (question && question.meta.status === "open" && troubleIn(question)) {
      console.log("Only the person can say how it goes on, and the question is open again.");
      return;
    }
    if (question?.meta.status === "agreed") {
      let begun: Awaited<ReturnType<typeof begin>>;
      try {
        begun = await begin(uri, call, true);
      } catch (error) {
        if (!(error instanceof Later)) throw error;
        console.error(error.message);
        process.exitCode = SOON;
        return;
      }
      // What a program has begun goes on until its end, because half of it would be worse.
      const { id, step, change } = begun;
      const result = change
        ? await reviseStep(question, id, step, change, call, stopped.signal)
        : isScript(step)
          ? await runScript(uri, id, step, call)
          : await doInWords(uri, id, step, call, stopped.signal);
      console.log(result);
      return;
    }
    if (!question || !hasAnswers(question)) {
      throw new Error(
        "There is no new answer with something left to do. For others, there is take.ts",
      );
    }
    console.log(await goOn(question, call, stopped.signal));
  },
});
