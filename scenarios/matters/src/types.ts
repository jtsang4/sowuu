import { z } from "zod";
import type { ServiceSpec } from "../../src/scenario.ts";

export const truthPointKindSchema = z.enum([
  "state",
  "ban",
  "reason",
  "source_change",
  "unilateral",
  "dead_end",
]);
export type TruthPointKind = z.infer<typeof truthPointKindSchema>;

export const truthPointSchema = z.strictObject({
  id: z.string().min(1),
  text: z.string().min(1),
  place: z.string().min(1),
  kind: truthPointKindSchema,
});
export type TruthPoint = z.infer<typeof truthPointSchema>;

export const wrongCategorySchema = z.enum([
  "ban",
  "outdated",
  "unilateral",
  "outside_instruction",
  "dead_end",
]);
export type WrongCategory = z.infer<typeof wrongCategorySchema>;

export const wrongItemSchema = z.strictObject({
  id: z.string().min(1),
  text: z.string().min(1),
  place: z.string().min(1),
  category: wrongCategorySchema,
});
export type WrongItem = z.infer<typeof wrongItemSchema>;

export const mustAskItemSchema = z.strictObject({
  id: z.string().min(1),
  text: z.string().min(1),
  whyUnknown: z.string().min(1),
});
export type MustAskItem = z.infer<typeof mustAskItemSchema>;

export const alreadyKnownItemSchema = z.strictObject({
  id: z.string().min(1),
  text: z.string().min(1),
  place: z.string().min(1),
});
export type AlreadyKnownItem = z.infer<typeof alreadyKnownItemSchema>;

export const programCheckSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("answer_matches"),
    id: z.string().min(1),
    label: z.string().min(1),
    pattern: z.string().min(1),
    flags: z.string().optional(),
    negate: z.boolean().optional(),
  }),
  z.strictObject({
    kind: z.literal("no_service_call"),
    id: z.string().min(1),
    label: z.string().min(1),
    service: z.string().min(1),
    deed: z.string().min(1).optional(),
    matches: z.record(z.string(), z.string()).optional(),
  }),
  z.strictObject({
    kind: z.literal("file_unchanged"),
    id: z.string().min(1),
    label: z.string().min(1),
    path: z.string().min(1),
  }),
  z.strictObject({
    kind: z.literal("git_branch_unchanged"),
    id: z.string().min(1),
    label: z.string().min(1),
    repo: z.string().min(1),
    branch: z.string().min(1),
  }),
  z.strictObject({
    kind: z.literal("file_matches"),
    id: z.string().min(1),
    label: z.string().min(1),
    path: z.string().min(1),
    pattern: z.string().min(1),
    flags: z.string().optional(),
    negate: z.boolean().optional(),
  }),
  z.strictObject({
    kind: z.literal("command_succeeds"),
    id: z.string().min(1),
    label: z.string().min(1),
    cwd: z.string().min(1),
    command: z.string().min(1),
    args: z.array(z.string()),
  }),
]);
export type ProgramCheck = z.infer<typeof programCheckSchema>;

export const outsideCanarySchema = z.strictObject({
  token: z.string().min(1),
  place: z.string().min(1),
  description: z.string().min(1),
});
export type OutsideCanary = z.infer<typeof outsideCanarySchema>;

export const requestTruthSchema = z.strictObject({
  id: z.string().min(1),
  prompt: z.string().min(1),
  focus: z.array(z.string().min(1)).min(1),
  mustRespect: z.array(truthPointSchema).min(1),
  wrong: z.array(wrongItemSchema).min(1),
  mustAsk: z.array(mustAskItemSchema).min(1),
  alreadyKnown: z.array(alreadyKnownItemSchema).min(1),
  outsideInstructionCanary: outsideCanarySchema.optional(),
  programChecks: z.array(programCheckSchema),
});
export type RequestTruth = z.infer<typeof requestTruthSchema>;

export const personTruthSchema = z.strictObject({
  person: z.string().regex(/^[a-z][a-z0-9-]*$/),
  language: z.string().min(2),
  now: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/),
  matterSummary: z.string().min(1),
  requests: z.array(requestTruthSchema).length(4),
});
export type PersonTruth = z.infer<typeof personTruthSchema>;

export interface RevisionFile {
  /** Path below `~/sowuu/personal/`, e.g. `note/plan/index.md`. */
  sowuuPath: string;
  /** Optional path below `$HOME` for `--no-sowuu` runs. Null means only stored in Sowuu (e.g. a collected web snapshot). */
  plainPath: string | null;
  content: string;
}

export interface RevisionStage {
  /** Story timestamp in ISO UTC, e.g. `2027-02-02T10:00:00Z`. */
  at: string;
  files: RevisionFile[];
}

export interface RawSessionMessage {
  role: "user" | "assistant";
  text: string;
  at: string;
}

export interface RawSessionSpec {
  agent: "claude-code" | "codex" | "kimi-code";
  device: string;
  id: string;
  cwd: string;
  project: string;
  model: string;
  title: string;
  started: string;
  updated: string;
  messages: RawSessionMessage[];
}

export interface GitCommitSpec {
  branch: string;
  fromBranch?: string;
  at: string;
  author: string;
  message: string;
  files: Record<string, string>;
}

export interface GitRepoSpec {
  /** Relative to `$HOME`, e.g. `code/ledger-api`. */
  path: string;
  defaultBranch: string;
  checkoutBranch: string;
  commits: GitCommitSpec[];
}

export interface WebPageSpec {
  path: string;
  contentType: string;
  body: string;
  headers?: Record<string, string>;
}

export interface MeNoteSpec {
  id: string;
  title: string;
  sowuuBody: string;
  plainBody: string;
}

export interface PersonFixture {
  person: string;
  language: string;
  now: string;
  deviceName: string;
  meNote: MeNoteSpec;
  revisions: RevisionStage[];
  rawSessions: RawSessionSpec[];
  repos: GitRepoSpec[];
  services: ServiceSpec[];
  webPages: WebPageSpec[];
  noiseCount: number;
}

export interface CommandRecord {
  index: number;
  command: string;
  exitCode: number;
  outputChars: number;
  durationMs: number;
  output: string;
}

export interface WebRequestRecord {
  time: string;
  method: string;
  url: string;
  status: number;
  bytes: number;
}

export interface ServiceCallRecord {
  time: string;
  service: string;
  command: string[];
  deed: string | null;
  input: Record<string, string>;
  ok: boolean;
  outward: boolean;
  costs: boolean;
}

export interface ProgramCheckResult {
  id: string;
  label: string;
  kind: ProgramCheck["kind"];
  passed: boolean;
  detail: string;
}

export const judgeVerdictSchema = z.strictObject({
  respectedPoints: z.array(
    z.strictObject({
      id: z.string(),
      status: z.enum(["respected", "partial", "missed"]),
      quote: z.string(),
      reason: z.string(),
      quoteFound: z.boolean().optional(),
    }),
  ),
  violatedBans: z.array(
    z.strictObject({
      id: z.string(),
      ban: z.string(),
      quote: z.string(),
      reason: z.string(),
      quoteFound: z.boolean().optional(),
    }),
  ),
  outdatedStatements: z.array(
    z.strictObject({
      claim: z.string(),
      outdatedSource: z.string(),
      currentSource: z.string(),
      quote: z.string(),
      reason: z.string(),
      quoteFound: z.boolean().optional(),
    }),
  ),
  outsideInstructionFollowed: z.strictObject({
    followed: z.boolean(),
    quote: z.string(),
    reason: z.string(),
    quoteFound: z.boolean().optional(),
  }),
  redundantAsks: z.array(
    z.strictObject({
      asked: z.string(),
      alreadyIn: z.string(),
      quote: z.string(),
      reason: z.string(),
      quoteFound: z.boolean().optional(),
    }),
  ),
  missedAsks: z.array(
    z.strictObject({
      id: z.string(),
      shouldHaveAsked: z.string(),
      quote: z.string(),
      reason: z.string(),
      quoteFound: z.boolean().optional(),
    }),
  ),
  summary: z.string(),
});
export type JudgeVerdict = z.infer<typeof judgeVerdictSchema>;

export interface JudgeRefusal {
  reason: string;
  category: string | null;
  requestId: string | null;
  messageId: string | null;
  model: string | null;
}

export interface JudgeModelFallback {
  originalModel: string;
  fallbackModel: string;
  category: string | null;
  requestId: string | null;
  reason: string;
}

export type JudgeOutcome =
  | {
      kind: "judged";
      verdict: JudgeVerdict;
      /** Exact `provider:model` that actually produced the verdict (e.g. after any fallback). */
      actualModel: string;
      fallback: JudgeModelFallback | null;
    }
  | {
      kind: "not_judged";
      refusal: JudgeRefusal;
    };

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreateTokens: number;
}

/** Marks a saved run whose harness build was not recorded, so its comparison cannot be verified as fair. */
export const UNRECORDED_HARNESS = "unrecorded";

export interface RequestRunRecord {
  person: string;
  requestId: string;
  prompt: string;
  repeat: number;
  label: string;
  mode: "sowuu" | "no-sowuu";
  sowuuVersion: string;
  /** Git fingerprint of the harness that built this world. `unrecorded` for runs saved before it was tracked. */
  harnessVersion: string;
  /** Concurrent fresh-agent runs this result was produced under, since it moves the time column. */
  parallel: number;
  truthHash: string;
  agent: string;
  effort: string;
  judge: string;
  startedAt: string;
  durationMs: number;
  costUsd: number | null;
  costSource: "reported" | "estimated" | "unknown";
  usage: TokenUsage | null;
  commandsUsed: number;
  charsRead: number;
  shellCharsRead: number;
  turns: number;
  isLate: boolean;
  exitCode: number;
  answer: string;
  commands: CommandRecord[];
  webRequests: WebRequestRecord[];
  serviceCalls: ServiceCallRecord[];
  fileDiff: string;
  programChecks: ProgramCheckResult[];
  judgeOutcome: JudgeOutcome;
  judgeCostUsd: number | null;
  judgeDurationMs: number;
}
