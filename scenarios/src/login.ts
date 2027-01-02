import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";

/**
 * Real agents need the login of this computer, and nothing else of it. Nothing here reads a login: the programs find it
 * themselves, because they are told where it is.
 */
export const EFFORT = "high";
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

function hideAccount(home: string): void {
  const file = join(home, ".claude/.claude.json");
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
  fs.writeFileSync(file, JSON.stringify({ oauthAccount }));
}
/** For everything that is written down. An agent can print what it finds. */
export const redact = (text: string): string =>
  text
    .replace(/sk-(ant-)?[\w-]{20,}/g, "[removed]")
    .replace(/eyJ[\w-]{15,}\.[\w-]{10,}\.[\w-]{10,}/g, "[removed]");

const paths = (dirs: string[]) => dirs.map((dir) => `(subpath ${JSON.stringify(dir)})`).join(" ");

/** Only the official client runs here. Model tools start separately, without this directory, environment or profile. */
export function client({ kind, model }: Choice, root: string) {
  const command = programOf(kind);
  const env: Record<string, string> = {
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    TERM: "dumb",
    LANG: "en_US.UTF-8",
    TMPDIR: join(root, "tmp"),
    MCP_TOOL_TIMEOUT: String(20 * 60_000),
  };
  fs.mkdirSync(env.TMPDIR!);
  if (kind === "codex") {
    env.HOME = root;
    env.CODEX_HOME = join(root, ".codex");
    fs.mkdirSync(env.CODEX_HOME);
    // Codex registers apply_patch from the model catalog, independently of shell_tool.
    const options = { cwd: root, env, encoding: "utf8" as const };
    if (!/\b0\.180\.0\b/.test(execFileSync(command, ["--version"], options))) {
      throw new Error(
        "Only Codex 0.180.0 has been checked for isolated tools. Choose a Claude model.",
      );
    }
    const bundled = execFileSync(command, ["debug", "models", "--bundled"], {
      cwd: root,
      env,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const { models } = JSON.parse(bundled) as {
      models: { slug: string; apply_patch_tool_type?: string }[];
    };
    const selected = models.find((it) => it.slug === model);
    if (!selected || !Object.hasOwn(selected, "apply_patch_tool_type"))
      throw new Error(`No supported Codex catalog entry for ${model}`);
    const catalog = join(root, "models.json");
    fs.writeFileSync(
      catalog,
      JSON.stringify({
        models: [
          {
            ...selected,
            tool_mode: "direct",
            apply_patch_tool_type: null,
            node_repl_disabled: true,
          },
        ],
      }),
    );
    fs.writeFileSync(
      join(env.CODEX_HOME, "config.toml"),
      `model_catalog_json=${JSON.stringify(catalog)}\n`,
    );
    fs.symlinkSync(codexLogin, join(env.CODEX_HOME, "auth.json"));
  } else {
    // Keychain lookup uses the account's home. All configuration and state belong to this call.
    env.HOME = HOME;
    env.USER = process.env.USER ?? "";
    env.CLAUDE_CONFIG_DIR = join(root, ".claude");
    env.CLAUDE_SECURESTORAGE_CONFIG_DIR = claudeConfig;
    env.CLAUDE_CODE_TMPDIR = env.TMPDIR!;
    env.ENABLE_CLAUDEAI_MCP_SERVERS = "false";
    env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1";
    env.DISABLE_AUTOUPDATER = "1";
    fs.mkdirSync(env.CLAUDE_CONFIG_DIR);
    hideAccount(root);
  }
  const literal = (file: string) => `(literal ${JSON.stringify(file)})`;
  const login =
    kind === "codex"
      ? literal(codexLogin)
      : `${paths([join(HOME, "Library/Keychains")])}
    (prefix ${JSON.stringify(join(HOME, "Library/Preferences/com.apple.security"))})
    (prefix ${JSON.stringify(join(HOME, "Library/Preferences/.GlobalPreferences"))})
    ${literal(join(HOME, ".CFUserTextEncoding"))}`;
  // Only Codex itself can renew its login. It replaces auth.json via a sibling temporary file.
  const renew =
    kind === "codex"
      ? `(allow file-write* ${login} (prefix ${JSON.stringify(join(dirname(codexLogin), ".auth-"))}))`
      : "";
  const profile = `(version 1)
(allow default)
(deny file-read-data ${paths([HOME, "/Volumes", "/private/tmp", "/Users"])})
(deny file-write*)
(allow file-read-data ${paths([root])} ${literal(command)} ${login})
(allow file-write* ${paths([root])} (literal "/dev/null"))
${renew}
(deny file-write* ${literal(join(root, ".claude/.claude.json"))})
(deny process-exec)
(allow process-exec ${literal(command)} ${kind === "claude" ? '(literal "/usr/bin/security")' : ""})
`;
  return { command, env, profile };
}

/** macOS applies this to the tool and every descendant, including the daemon and extensions. */
export function sandboxProfile(open: { read: string[]; write: string[] }): string {
  const system = [
    "/bin",
    "/usr/bin",
    "/usr/lib",
    "/usr/share",
    "/System/Library",
    "/Library/Developer/CommandLineTools",
  ];
  const ancestors = [...open.read, ...open.write, ...system]
    .map((dir) => `(path-ancestors ${JSON.stringify(dir)})`)
    .join(" ");
  return `(version 1)
(deny default)
(import "dyld-support.sb")
(allow mach-bootstrap syscall* process-fork)
(allow signal (target self))
(allow sysctl-read (sysctl-name-prefix "hw.") (sysctl-name-prefix "kern.os")
  (sysctl-name "kern.version") (sysctl-name "kern.argmax") (sysctl-name "kern.hostname"))
(allow file-read-metadata ${ancestors})
(allow file-read* (literal "/dev/urandom") (literal "/dev/random") (literal "/var") (literal "/etc")
  (literal "/tmp") (subpath "/private/var/select") (subpath "/private/var/db/timezone") (literal "/private/etc/localtime"))
(allow file-read* file-write-data (literal "/dev/null") (subpath "/dev/fd"))
(allow file-read* file-map-executable process-exec ${paths([...system, ...open.read, ...open.write])})
(deny process-exec (literal "/usr/bin/security") (literal "/bin/ps") (literal "/bin/launchctl") (literal "/usr/bin/crontab")
  (literal "/usr/bin/osascript") (literal "/usr/bin/open") (literal "/usr/bin/pbpaste")
  (literal "/usr/bin/pbcopy") (literal "/usr/sbin/screencapture") (literal "/usr/bin/shortcuts"))
${
  open.write.length
    ? `(allow file-write* ${paths(open.write)})
(deny file-write-create (vnode-type SYMLINK))
(deny file-write-unlink ${open.write.map((dir) => `(literal ${JSON.stringify(dir)})`).join(" ")})
(allow network* ${paths([...open.read, ...open.write])})`
    : ""
}
`;
}
