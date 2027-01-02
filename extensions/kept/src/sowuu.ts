/** Asks the collector of this device to do what is due. */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { sowuuCommand } from "@sowuu/sdk";

const run = promisify(execFile);

interface Subscription {
  id: string;
  extension: string;
  enabled: boolean;
  here: boolean;
  params: { program?: string };
}

async function sowuu<T>(...args: string[]): Promise<T> {
  const [program, all] = sowuuCommand(["--json", ...args]);
  const { stdout } = await run(program, all, { windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  return (stdout.trim() ? JSON.parse(stdout) : undefined) as T;
}

/**
 * Each device checks the pages that were kept on it, so each has a subscription of its own, and one more for
 * each program. So a login that is missing marks only the pages that need it.
 */
async function subscription(program: string, resume = false): Promise<string> {
  const all = (await sowuu<Subscription[]>("auto", "ls")).filter(
    (s) => s.extension === "kept" && (s.params.program ?? "") === program,
  );
  const paused = all.find((s) => !s.enabled);
  if (paused) {
    if (resume && paused.here) {
      await sowuu("auto", "resume", paused.id);
      return paused.id;
    }
    throw new Error(
      `The person paused the saved copies. If they agree, \`sowuu auto resume ${paused.id}\` goes on.`,
    );
  }
  const own =
    all.find((s) => s.here) ??
    (await sowuu<Subscription>(
      "auto",
      "add",
      "kept/pages",
      ...(program ? [`program=${program}`] : []),
    ));
  return own.id;
}

/** Runs the collector until `isDone`, because a run that had already begun can miss what was asked. */
export async function collect(
  program: string,
  isDone: () => boolean,
  resume = false,
): Promise<void> {
  const id = await subscription(program, resume);
  let problem: unknown;
  for (let i = 0; i < 4; i++) {
    problem = undefined;
    // It also fails when another page needs a login.
    await sowuu("auto", "run", id).catch((error: unknown) => (problem = error));
    if (isDone()) return;
  }
  if (problem) throw new Error(`Sowuu could not collect: ${said(problem)}`);
}

const said = (error: unknown): string => {
  const { stderr, stdout, message } = error as {
    stderr?: string;
    stdout?: string;
    message: string;
  };
  return (stderr?.trim() || stdout?.trim() || message).slice(0, 400);
};

/** Whether the person deleted it. Sowuu then does not store it again. */
export async function isDeleted(uri: string): Promise<boolean> {
  const { items } = await sowuu<{ items: { uri: string }[] }>(
    "ls",
    "kept",
    "--deleted",
    "--limit",
    "5000",
  );
  return items.some((item) => item.uri === uri);
}
