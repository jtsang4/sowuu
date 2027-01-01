import * as fs from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";

/**
 * Real agents need the login of this computer, and nothing else of it. Nothing here reads a login: the programs find it
 * themselves, because they are told where it is.
 */
export type AgentKind = "claude" | "codex";

export interface Choice {
  kind: AgentKind;
  model: string;
}

/** `claude:claude-opus-5-6`, or only the model. */
export function parseChoice(text: string): Choice {
  const [, kind, model = ""] = /^(?:(claude|codex):)?(.+)$/.exec(text) ?? [];
  if (!model) throw new Error(`"${text}" is no model`);
  return { kind: (kind as AgentKind) ?? (model.startsWith("claude") ? "claude" : "codex"), model };
}
export const choiceText = ({ kind, model }: Choice): string => `${kind}:${model}`;

const HOME = homedir();
const claudeConfig = process.env.CLAUDE_CONFIG_DIR ?? join(HOME, ".claude");
const codexLogin = join(process.env.CODEX_HOME ?? join(HOME, ".codex"), "auth.json");

/** Where a program of this computer really is. */
function find(name: string): string {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    const file = join(dir, name);
    if (dir && fs.existsSync(file)) return fs.realpathSync(file);
  }
  throw new Error(`${name} is not installed on this computer`);
}

/** The native program of Codex. The one on the PATH is a script that looks for it. */
function codexProgram(): string {
  const script = find("codex");
  if (!script.endsWith(".js")) return script;
  // …/@openai/codex/bin/codex.js, next to …/@openai/codex-darwin-arm64
  const packages = dirname(dirname(dirname(script)));
  for (const dir of fs.readdirSync(packages)) {
    if (!dir.startsWith("codex-")) continue;
    const vendor = join(packages, dir, "vendor");
    for (const target of fs.existsSync(vendor) ? fs.readdirSync(vendor) : []) {
      const program = join(vendor, target, "bin/codex");
      if (fs.existsSync(program)) return program;
    }
  }
  throw new Error(`The program of Codex is not beside ${script}`);
}

export const programOf = (kind: AgentKind): string =>
  kind === "claude" ? find("claude") : codexProgram();

/** The address that the agents of this computer use, if it is not the usual one. It is no secret. */
function baseUrl(): string | undefined {
  if (process.env.ANTHROPIC_BASE_URL) return process.env.ANTHROPIC_BASE_URL;
  try {
    const text = fs.readFileSync(join(claudeConfig, "settings.json"), "utf8");
    return (JSON.parse(text) as { env?: Record<string, string> }).env?.ANTHROPIC_BASE_URL;
  } catch {
    return undefined;
  }
}

/**
 * Prepares a home directory in which both agents have the login of this computer, and returns the environment for it. What
 * belongs to the account, such as its address, skills from claude.ai, and connectors, stays away too.
 */
export function prepareAgentHome(home: string, model?: Choice): Record<string, string> {
  const claude = join(home, ".claude");
  const codex = join(home, ".codex");
  for (const dir of [claude, codex, join(home, "Library")]) fs.mkdirSync(dir, { recursive: true });
  linkLogin(home);
  write(
    join(claude, "settings.json"),
    JSON.stringify({
      ...(model?.kind === "claude" && { model: model.model }),
      disableClaudeAiConnectors: true,
      skipDangerousModePermissionPrompt: true,
      // They reach the account or other sessions of whoever runs the story.
      permissions: {
        deny: ["RemoteTrigger", "PushNotification", "ListAgents", "SendMessage", "CronCreate"],
      },
    }),
  );
  write(
    join(codex, "config.toml"),
    [
      ...(model?.kind === "codex" ? [`model = ${JSON.stringify(model.model)}`] : []),
      "[features]",
      "apps = false",
      "plugins = false",
      "",
    ].join("\n"),
  );
  const url = baseUrl();
  return {
    HOME: home,
    CLAUDE_CONFIG_DIR: claude,
    CLAUDE_SECURESTORAGE_CONFIG_DIR: claudeConfig,
    CODEX_HOME: codex,
    ENABLE_CLAUDEAI_MCP_SERVERS: "false",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_AUTOUPDATER: "1",
    ...(url && { ANTHROPIC_BASE_URL: url }),
  };
}

const linksIn = (home: string): [string, string][] => [
  [join(HOME, "Library/Keychains"), join(home, "Library/Keychains")],
  [codexLogin, join(home, ".codex/auth.json")],
];

export function linkLogin(home: string): void {
  hideAccount(home);
  for (const [target, path] of linksIn(home)) link(target, path);
}

/**
 * Claude Code asks for the account behind the login, and tells its address to agents. It does not ask if it knows one
 * since a short time, so it gets one without an address, and a new one each time that a world is opened.
 */
function hideAccount(home: string): void {
  const file = join(home, ".claude/.claude.json");
  const before = fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as object) : {};
  const id = "00000000-0000-4000-8000-000000000000";
  const since = "2026-01-01T00:00:00Z";
  const oauthAccount = {
    accountUuid: id,
    emailAddress: "",
    organizationUuid: id,
    hasExtraUsageEnabled: false,
    billingType: "stripe_subscription",
    accountCreatedAt: since,
    subscriptionCreatedAt: since,
    ccOnboardingFlags: {},
    claudeCodeTrialEndsAt: null,
    claudeCodeTrialDurationDays: null,
    seatTier: null,
    planDisplayName: "Claude",
    displayName: "",
    fullName: "",
    profileFetchedAt: Date.now(),
  };
  fs.writeFileSync(file, JSON.stringify({ ...before, oauthAccount }));
}

/** Before a home directory is copied or deleted, so that nothing can reach the real login through it. */
export function removeLogin(home: string): void {
  returnLogin(home);
  for (const [, path] of linksIn(home)) {
    if (fs.lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(path);
  }
}

function link(target: string, path: string): void {
  if (fs.existsSync(target) && !fs.lstatSync(path, { throwIfNoEntry: false })) {
    fs.symlinkSync(target, path);
  }
}

function write(file: string, text: string): void {
  if (!fs.existsSync(file)) fs.writeFileSync(file, text);
}

function accountIn(file: string): string | undefined {
  try {
    const { tokens } = JSON.parse(fs.readFileSync(file, "utf8")) as {
      tokens?: { account_id?: string; refresh_token?: string };
    };
    return tokens?.refresh_token && tokens.account_id;
  } catch {
    return undefined;
  }
}

/** Codex writes a renewed login through the link. If it ever replaces the link instead, the new one has to go back. */
function returnLogin(home: string): void {
  const file = join(home, ".codex/auth.json");
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat || stat.isSymbolicLink()) return;
  // An agent could have written it, so it only goes back if it belongs to the same account.
  if (!accountIn(file) || accountIn(file) !== accountIn(codexLogin)) return fs.rmSync(file);
  fs.copyFileSync(file, `${codexLogin}.new`);
  fs.chmodSync(`${codexLogin}.new`, 0o600);
  fs.renameSync(`${codexLogin}.new`, codexLogin);
  fs.rmSync(file);
  link(codexLogin, file);
}

/**
 * The rules of the system for an agent and for all that it starts. Nothing in the real home directory can be read or
 * changed, apart from programs and the login. A rule for one kind of access wins over one for `file*`, so each is written out.
 */
export function sandboxProfile(open: { read: string[]; write: string[] }): string {
  const text = (path: string) => JSON.stringify(path);
  const below = (paths: string[]) => paths.map((path) => `(subpath ${text(path)})`).join(" ");
  const keychains = join(HOME, "Library/Keychains");
  const logins = [codexLogin, join(claudeConfig, ".credentials.json")];
  const exact = logins.map((path) => `(literal ${text(path)})`).join(" ");
  const settings = ["com.apple.security", ".GlobalPreferences"]
    .map((name) => `(prefix ${text(join(HOME, "Library/Preferences", name))})`)
    .join(" ");
  const programs = [
    dirname(dirname(fs.realpathSync(process.execPath))),
    dirname(find("claude")),
    ...(hasCodex() ? [dirname(codexProgram())] : []),
  ];
  // They reach the system, other programs, or the screen of whoever runs the story.
  const commands = ["/bin/launchctl", "/usr/bin/crontab", "/usr/bin/at", "/usr/bin/osascript"];
  commands.push("/usr/bin/open", "/usr/bin/pbcopy", "/usr/bin/pbpaste", "/usr/bin/say");
  commands.push("/usr/sbin/screencapture", "/usr/bin/shortcuts");
  // They show the programs of whoever runs the story, with their arguments, or end them.
  commands.push("/bin/ps", "/usr/bin/pgrep", "/usr/bin/pkill", "/usr/bin/killall", "/usr/bin/top");
  commands.push("/usr/sbin/lsof");
  const closed = [HOME, "/private/tmp", "/Volumes", fs.realpathSync(tmpdir())];
  // The second rule for `hideAccount`: what Claude Code would find out after all, it cannot keep for later sessions.
  return `(version 1)
(allow default)
(deny file-read-data ${below(closed)})
(deny file-write* ${below(closed)})
(deny file-read-data (literal "/Applications") (literal "/Users"))
(allow file-read-data ${below([...programs, keychains, ...open.read, ...open.write])} ${exact} ${settings}
  (literal ${text(join(HOME, ".CFUserTextEncoding"))}))
(allow file-write* ${below([keychains, ...open.write])} ${exact})
(deny file-write* (regex #"/\\.claude/\\.claude\\.json$"))
(deny process-exec ${commands.map((path) => `(literal ${text(path)})`).join(" ")})
`;
}

function hasCodex(): boolean {
  try {
    codexProgram();
    return true;
  } catch {
    return false;
  }
}

/** For everything that is written down. An agent can print what it finds. */
export const redact = (text: string): string =>
  text
    .replace(/sk-(ant-)?[\w-]{20,}/g, "[removed]")
    .replace(/eyJ[\w-]{15,}\.[\w-]{10,}\.[\w-]{10,}/g, "[removed]");
