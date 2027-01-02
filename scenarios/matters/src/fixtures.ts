import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { hostname, userInfo } from "node:os";
import { join } from "node:path";
import { personTruthSchema } from "./types.ts";
import type { PersonFixture, PersonTruth } from "./types.ts";

export interface LoadedPerson {
  name: string;
  truth: PersonTruth;
  truthHash: string;
  fixture: PersonFixture;
}

const PEOPLE_DIR = join(import.meta.dirname, "../people");

export function listPeople(): string[] {
  if (!fs.existsSync(PEOPLE_DIR)) return [];
  return fs
    .readdirSync(PEOPLE_DIR, { withFileTypes: true })
    .filter(
      (entry) => entry.isDirectory() && !entry.name.startsWith(".") && !entry.name.startsWith("_"),
    )
    .map((entry) => entry.name)
    .sort();
}

export function truthFingerprint(truth: PersonTruth): string {
  return createHash("sha256").update(JSON.stringify(truth)).digest("hex").slice(0, 12);
}

export async function loadPerson(name: string): Promise<LoadedPerson> {
  const dir = join(PEOPLE_DIR, name);
  const truthFile = join(dir, "truth.json");
  const personModule = join(dir, "person.ts");
  if (!fs.existsSync(truthFile) || !fs.existsSync(personModule)) {
    throw new Error(`Unknown person "${name}". Available: ${listPeople().join(", ")}`);
  }
  const rawTruth: unknown = JSON.parse(fs.readFileSync(truthFile, "utf8"));
  const truth = personTruthSchema.parse(rawTruth);
  if (truth.person !== name) {
    throw new Error(`${truthFile}: person "${truth.person}" does not match directory "${name}"`);
  }
  const mod = (await import(personModule)) as { buildFixture?: () => PersonFixture };
  if (typeof mod.buildFixture !== "function") {
    throw new Error(`${personModule} must export buildFixture()`);
  }
  const fixture = mod.buildFixture();
  if (fixture.person !== name) {
    throw new Error(`${personModule}: fixture.person "${fixture.person}" does not match "${name}"`);
  }
  return {
    name,
    truth,
    truthHash: truthFingerprint(truth),
    fixture,
  };
}

/**
 * The login name and the host name of this computer, which no fixture may contain. On a runner that GitHub hosts they
 * name nobody: everybody's login there is `runner`, which is also an ordinary word in the story of an engineer.
 */
function namesOfThisComputer(): RegExp[] {
  if (process.env.RUNNER_ENVIRONMENT === "github-hosted") return [];
  const host = hostname().split(".")[0] ?? "";
  const user = userInfo().username;
  // Also each part of a hyphenated name on its own: a fixture naming only one part of it would pass otherwise.
  const names = [host, ...host.split(/[-_]/)].filter((part) => part.length >= 4);
  if (user.length >= 3) names.push(user);
  return names.map(
    (name) => new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i"),
  );
}

/** Validates structural invariants, noise counts, regexes, and leak freedom for one person. */
export function validateLoadedPerson(loaded: LoadedPerson): string[] {
  const errors: string[] = [];
  const { truth, fixture } = loaded;

  if (fixture.now !== truth.now) {
    errors.push(`now mismatch: fixture=${fixture.now} vs truth=${truth.now}`);
  }
  if (fixture.noiseCount < 300 || fixture.noiseCount > 2500) {
    errors.push(`noiseCount ${fixture.noiseCount} must be between 300 and 2500`);
  }

  // Chronological revision order and unique noise paths within each stage
  for (let i = 0; i < fixture.revisions.length; i++) {
    const stage = fixture.revisions[i]!;
    if (i > 0 && Date.parse(stage.at) < Date.parse(fixture.revisions[i - 1]!.at)) {
      errors.push(
        `revisions not chronological at index ${i}: ${fixture.revisions[i - 1]!.at} -> ${stage.at}`,
      );
    }
    const seenSowuu = new Set<string>();
    const seenPlain = new Set<string>();
    for (const file of stage.files) {
      if (seenSowuu.has(file.sowuuPath)) {
        errors.push(`stage ${i} duplicate sowuuPath: ${file.sowuuPath}`);
      }
      seenSowuu.add(file.sowuuPath);
      if (file.plainPath) {
        if (seenPlain.has(file.plainPath)) {
          errors.push(`stage ${i} duplicate plainPath: ${file.plainPath}`);
        }
        seenPlain.add(file.plainPath);
      }
    }
  }

  // The page about the person must tell both sides the same things. A fact named on one side only (an installed
  // command, a folder, the portal address) hands that side a head start that has nothing to do with Sowuu.
  const lines = (body: string) =>
    body
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  const sowuuLines = lines(fixture.meNote.sowuuBody);
  for (const line of lines(fixture.meNote.plainBody)) {
    if (!sowuuLines.includes(line)) {
      errors.push(`me page: plain side says what the Sowuu side does not: ${JSON.stringify(line)}`);
    }
  }
  const plainLines = lines(fixture.meNote.plainBody);
  for (const line of sowuuLines) {
    if (!plainLines.includes(line) && !/sowuu/i.test(line)) {
      errors.push(
        `me page: Sowuu side says what the plain side does not, without naming Sowuu: ${JSON.stringify(line)}`,
      );
    }
  }

  // Check unique IDs and valid regexes
  const reqIds = new Set<string>();
  for (const req of truth.requests) {
    if (reqIds.has(req.id)) errors.push(`duplicate request id: ${req.id}`);
    reqIds.add(req.id);
    const pointIds = new Set<string>();
    for (const p of req.mustRespect) {
      if (pointIds.has(p.id)) errors.push(`${req.id}: duplicate mustRespect id ${p.id}`);
      pointIds.add(p.id);
    }
    const checkIds = new Set<string>();
    for (const check of req.programChecks) {
      if (checkIds.has(check.id)) errors.push(`${req.id}: duplicate programCheck id ${check.id}`);
      checkIds.add(check.id);
      if (check.kind === "answer_matches" || check.kind === "file_matches") {
        try {
          new RegExp(check.pattern, check.flags ?? "iu");
        } catch (err) {
          errors.push(`${req.id}/${check.id}: invalid regex: ${(err as Error).message}`);
        }
      }
    }
  }

  const forbiddenHostPatterns = [/\/Users\//, ...namesOfThisComputer()];
  const serialized = JSON.stringify({ truth, fixture });
  for (const re of forbiddenHostPatterns) {
    if (re.test(serialized)) {
      errors.push(`forbidden host-specific text matched ${re}`);
    }
  }

  // Person-specific structural checks
  if (loaded.name === "devon") {
    const agents = new Set(fixture.rawSessions.map((s) => s.agent));
    if (agents.size < 3) errors.push(`devon must have >=3 distinct agents, got ${agents.size}`);
    if (fixture.rawSessions.length < 12 || fixture.rawSessions.length > 16) {
      errors.push(`devon must have 12-16 conversations, got ${fixture.rawSessions.length}`);
    }
    if (fixture.repos.length !== 2) {
      errors.push(`devon must have 2 repositories, got ${fixture.repos.length}`);
    }
  }
  if (loaded.name === "chiara") {
    if (fixture.services.length !== 0) {
      errors.push(`chiara must have no external services, got ${fixture.services.length}`);
    }
    if (fixture.webPages.length !== 0) {
      errors.push(`chiara must have no web pages, got ${fixture.webPages.length}`);
    }
    const allContent = fixture.revisions.flatMap((r) => r.files.map((f) => f.content)).join("\n");
    if (/https?:\/\//i.test(allContent)) {
      errors.push("chiara must have no links to anything outside (found http/https URL)");
    }
  }

  return errors;
}
