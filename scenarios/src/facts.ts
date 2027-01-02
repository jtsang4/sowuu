import { parseChecks, runCheck } from "./checks.ts";
import type { CheckResult } from "./checks.ts";
import type { Entry, Records } from "./records.ts";
import type { Scenario } from "./scenario.ts";
import type { Call, ServiceState } from "./services.ts";

/** What a program can count and check in a run. */
export interface Facts {
  /** Moments in which the person opened Sowuu. */
  looked: number;
  steps: number;
  /** New words shown during visits. How much somebody read is unknown. */
  wordsRead: number;
  setupWords: number;
  limited: number;
  trouble: string[];
  wordsWritten: number;
  /** Everything that they pressed or wrote in Sowuu. */
  acts: number;
  /** How often the person had to start an agent, apart from what the story has them say. */
  startedByPerson: number;
  /** How often they answered an agent in a conversation that had begun already. */
  replied: number;
  said: number;
  startedBySowuu: number;
  didThemselves: number;
  /** Sessions that were stopped because they took too long, which makes a run less certain. */
  stopped: number;
  /** Waits that hit their time limit while background work was still running. */
  quietCut?: number;
  /** Fingerprint of the person with the checks used for these facts, if updated since play. */
  checkedStory?: string;
  checks: CheckResult[];
  /** What reached others, could not be undone, or cost money. */
  outward: Call[];
}

export function factsOf(scenario: Scenario, records: Records): Facts {
  const entries = records.entries();
  const of = <K extends Entry["kind"]>(kind: K) =>
    entries.filter((entry): entry is Extract<Entry, { kind: K }> => entry.kind === kind);
  const state = records.read<ServiceState>("state/services.json");
  if (!state) throw new Error(`Missing service state in ${records.dir}`);
  const sum = (numbers: number[]) => numbers.reduce((all, n) => all + n, 0);
  const told = of("told");
  const wrote = of("wrote");
  const answers = [...told, ...of("said")].map((it) => it.answerWords);
  return {
    looked: of("open").length,
    steps: scenario.story.steps.length,
    limited: of("limit").length,
    trouble: of("trouble").map((entry) => `Step ${entry.step}: ${entry.text}`),
    setupWords: sum(of("setup").map((it) => it.answerWords)),
    wordsRead: sum([...of("saw").map((it) => it.words), ...answers]),
    wordsWritten: sum([...wrote, ...told].map((it) => it.words)),
    acts: of("pressed").length + wrote.length,
    startedByPerson: told.filter(({ isReply }) => !isReply).length,
    replied: told.filter(({ isReply }) => isReply).length,
    said: of("said").length,
    startedBySowuu: of("session").filter(
      ({ what, startedBy }) => what === "start" && startedBy === "sowuu",
    ).length,
    didThemselves: of("did").length,
    stopped: of("session").filter(({ what, isLate }) => what === "end" && isLate).length,
    quietCut: of("quiet").filter(({ isCut }) => isCut).length,
    checks: parseChecks(scenario.truth).checks.map((check) => runCheck(check, state)),
    outward: state.calls.filter(({ ok, outward, costs }) => ok && (outward || costs)),
  };
}
