import * as fs from "node:fs";
import { homedir } from "node:os";
import { basename, join, posix, win32 } from "node:path";

export interface ToolScanOptions {
  home?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}

export interface DeviceTools {
  programs: string[];
  morePrograms: number;
  skills: { name: string; summary: string }[];
  moreSkills: number;
  connectors: string[];
  moreConnectors: number;
  skipped: { system: number; packages: number };
}

const MAX_PROGRAMS = 30;
const MAX_SKILLS = 35;
const MAX_CONNECTORS = 30;
const MAX_DIR_UNFILTERED = 60;
const MAX_SUMMARY_LATIN = 76;
const MAX_SUMMARY_CJK = 42;
const MAX_OUTPUT_WORDS = 380;

/** Plumbing programs that are not personal services of the user. */
const PLUMBING = new Set([
  "sowuu",
  "claude",
  "codex",
  "agy",
  "antigravity",
  "pi",
  "droid",
  "grok",
  "kimi",
  "kimi-code",
  "cursor",
  "cursor-agent",
  "amp",
  "agent",
  "node",
  "npm",
  "npx",
  "pnpm",
  "pnpx",
  "yarn",
  "yarnpkg",
  "bun",
  "bunx",
  "deno",
  "python",
  "python3",
  "pip",
  "pip3",
  "uv",
  "uvx",
  "ruby",
  "gem",
  "go",
  "gofmt",
  "cargo",
  "rustc",
  "rustup",
  "git",
  "sh",
  "bash",
  "zsh",
  "fish",
  "date",
  "hostname",
  "uname",
  "ps",
  "pgrep",
  "pkill",
  "crontab",
  "launchctl",
  "code",
  "zed",
  "docker",
  "docker-compose",
  "docker-credential-osxkeychain",
  "kubectl",
  "orb",
  "orbctl",
]);

const UNIX_SYSTEM_EXACT = new Set([
  "/bin",
  "/sbin",
  "/usr/bin",
  "/usr/sbin",
  "/usr/games",
  "/usr/libexec",
  "/usr/local/sbin",
]);

const UNIX_SYSTEM_PREFIXES = [
  "/system/",
  "/library/apple/",
  "/library/developer/",
  "/usr/libexec/",
];

const PACKAGE_DIR_RE =
  /(?:^|\/)(?:opt\/homebrew|home\/linuxbrew|opt\/local|nix|snap|var\/lib\/flatpak|usr\/local\/cellar|cellar|scoop|chocolatey|winget|mise|asdf|\.nvm|nvm|fnm|volta|nodenv|pyenv|rbenv|jenv|\.gvm|gvm|sdkman|conda|miniconda|anaconda|mamba|pyenv-win|\.cargo|cargo|\.rustup|\.bun|\.deno|pnpm|\.npm|npm-global|\.yarn|go\/bin|node_modules\/\.bin|\.venv\/bin|venv\/bin|android\/sdk|flutter\/bin|\.orbstack|\.docker|\.antigravity|\.gemini|\.kimi-code|\.claude|\.codex|\.pi|\.factory|\.grok|program files|program files \(x86\)|appdata\/roaming\/npm)(?:\/|$)/i;

const PACKAGE_LINK_RE =
  /(?:^|\/)(?:opt\/homebrew|cellar|linuxbrew|nix\/store|opt\/local|snap|system|library\/developer|scoop|chocolatey|\.local\/share\/claude|\.grok|\.pi|\.amp|\.orbstack)(?:\/|$)|\.app\/contents\//i;

const BACKUP_RE = /\.(?:old|bak|tmp|swp|orig)$|~$/i;

function normalizePath(raw: string): string {
  const cleaned = raw.trim().replace(/^"(.*)"$/, "$1");
  const isWinHost = process.platform === "win32";
  const normalized = isWinHost ? win32.normalize(cleaned) : posix.normalize(cleaned);
  return normalized.replace(/[\\/]+$/, "") || (isWinHost ? normalized : "/");
}

function slashLower(path: string): string {
  return path.replaceAll("\\", "/").toLowerCase();
}

function classifyDir(
  dir: string,
  env: NodeJS.ProcessEnv,
  isWin: boolean,
): "system" | "package" | "user" {
  const low = slashLower(dir);
  if (isWin) {
    const winRoot = slashLower(env.SystemRoot || env.WINDIR || "C:\\Windows").replace(/\/+$/, "");
    if (low === winRoot || low.startsWith(`${winRoot}/`)) return "system";
    if (low.includes("/program files/common files")) return "system";
  } else {
    if (UNIX_SYSTEM_EXACT.has(low) || UNIX_SYSTEM_PREFIXES.some((p) => low.startsWith(p))) {
      return "system";
    }
  }
  if (PACKAGE_DIR_RE.test(low)) return "package";
  return "user";
}

function winExts(env: NodeJS.ProcessEnv): Set<string> {
  const raw = env.PATHEXT || ".COM;.EXE;.BAT;.CMD;.PS1";
  return new Set(
    raw
      .split(";")
      .map((ext) => ext.trim().toLowerCase())
      .filter(Boolean),
  );
}

function executableName(
  dir: string,
  entry: fs.Dirent,
  isWin: boolean,
  exts: Set<string>,
): { name: string; full: string } | null {
  if (entry.name.startsWith(".") || BACKUP_RE.test(entry.name)) return null;
  const full = join(dir, entry.name);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(full);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;
  if (isWin) {
    const dot = entry.name.lastIndexOf(".");
    if (dot <= 0) return null;
    const ext = entry.name.slice(dot).toLowerCase();
    if (!exts.has(ext)) return null;
    return { name: entry.name.slice(0, dot), full };
  }
  try {
    fs.accessSync(full, fs.constants.X_OK);
  } catch {
    return null;
  }
  return { name: entry.name, full };
}

function isPackageLink(full: string, isWin: boolean): boolean {
  if (isWin) return false;
  try {
    const lst = fs.lstatSync(full);
    if (!lst.isSymbolicLink()) return false;
    const target = fs.readlinkSync(full);
    if (PACKAGE_LINK_RE.test(slashLower(target))) return true;
    const resolved = fs.realpathSync(full);
    return PACKAGE_LINK_RE.test(slashLower(resolved));
  } catch {
    return false;
  }
}

function isPersonalBinDir(dir: string, home: string, isWin: boolean): boolean {
  const lowDir = slashLower(dir).replace(/\/+$/, "");
  const lowHome = slashLower(home).replace(/\/+$/, "");
  if (!lowHome) return false;
  if (lowDir === `${lowHome}/bin` || lowDir === `${lowHome}/.local/bin`) return true;
  return isWin && lowDir === `${lowHome}/appdata/local/bin`;
}

function scanPrograms(env: NodeJS.ProcessEnv, isWin: boolean, home: string) {
  const delimiter = isWin ? ";" : ":";
  const pathVal = env.PATH ?? env.Path ?? "";
  const exts = isWin ? winExts(env) : new Set<string>();
  const seenDirs = new Set<string>();
  const seenNames = new Set<string>();
  const found: string[] = [];
  const skipped = { system: 0, packages: 0 };

  for (const raw of pathVal.split(delimiter).filter(Boolean)) {
    const dir = normalizePath(raw);
    const key = isWin ? dir.toLowerCase() : dir;
    if (seenDirs.has(key)) continue;
    seenDirs.add(key);

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }

    const kind = classifyDir(dir, env, isWin);
    if (kind === "system" || kind === "package") {
      let count = 0;
      for (const entry of entries) {
        if (!entry.name.startsWith(".") && !BACKUP_RE.test(entry.name)) count++;
      }
      if (kind === "system") skipped.system += count;
      else skipped.packages += count;
      continue;
    }

    const dirNames: string[] = [];
    let dirPkg = 0;
    for (const entry of entries) {
      const exec = executableName(dir, entry, isWin, exts);
      if (!exec) continue;
      if (PLUMBING.has(exec.name.toLowerCase())) continue;
      if (isPackageLink(exec.full, isWin)) {
        dirPkg++;
        continue;
      }
      dirNames.push(exec.name);
    }
    skipped.packages += dirPkg;

    // A non-standard shared directory holding hundreds of binaries is almost certainly a package store.
    // Personal bin directories (~/bin, ~/.local/bin) are capped via MAX_PROGRAMS rather than dropped.
    if (!isPersonalBinDir(dir, home, isWin) && dirNames.length > MAX_DIR_UNFILTERED) {
      skipped.packages += dirNames.length;
      continue;
    }
    for (const name of dirNames) {
      const lower = name.toLowerCase();
      if (seenNames.has(lower)) continue;
      seenNames.add(lower);
      found.push(name);
    }
  }

  found.sort((a, b) => a.localeCompare(b));
  return {
    programs: found.slice(0, MAX_PROGRAMS),
    morePrograms: Math.max(0, found.length - MAX_PROGRAMS),
    skipped,
  };
}

const UNSAFE_CHARS_RE = /[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

function cleanText(text: string): string {
  return text.replace(UNSAFE_CHARS_RE, "").replace(/\s+/g, " ").trim();
}

function firstSentence(text: string): string {
  const clean = cleanText(text);
  const sentence = /^.*?[.。!?！？](?=\s|$)/u.exec(clean)?.[0] ?? clean;
  const isCjk = /\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Hangul}/u.test(
    sentence,
  );
  const limit = isCjk ? MAX_SUMMARY_CJK : MAX_SUMMARY_LATIN;
  if (sentence.length <= limit) return sentence;
  if (isCjk) return `${sentence.slice(0, limit)}…`;
  const cut = sentence.slice(0, limit).replace(/\s+\S*$/, "");
  return `${cut || sentence.slice(0, limit)}…`;
}

function scrubHome(text: string, home: string): string {
  const clean = home.replace(/[\\/]+$/, "");
  let out = text;
  if (clean) {
    out = out.replaceAll(clean, "~");
    const doubled = clean.replaceAll("\\", "\\\\");
    if (doubled !== clean) out = out.replaceAll(doubled, "~");
    const user = basename(clean);
    if (user && user.length >= 2) {
      const escaped = user.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      out = out.replace(
        new RegExp(`(?:/Users/|/home/|[A-Za-z]:\\\\+Users\\\\+)${escaped}(?=[/\\\\]|\\b)`, "gi"),
        "~",
      );
    }
  }
  // Also scrub other literal user home paths (POSIX and Windows, single or escaped backslashes).
  out = out.replace(
    /(?:\/Users\/|\/home\/|[A-Za-z]:\\+Users\\+)[^/\\\s"'`<>|]+(?=[/\\]|\b)/gi,
    "~",
  );
  return out;
}

function stripQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseFrontmatter(raw: string): { name?: string; description?: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(raw);
  if (!match) return {};
  const lines = match[1]!.split(/\r?\n/);
  const result: { name?: string; description?: string } = {};
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const kv = /^(name|description)\s*:\s*(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1] as "name" | "description";
    let value = kv[2]!.trim();
    if (value === ">" || value === "|" || value === ">-" || value === "|-") {
      const parts: string[] = [];
      while (i + 1 < lines.length && /^[ \t]+/.test(lines[i + 1]!)) {
        parts.push(lines[++i]!.trim());
      }
      value = parts.join(" ");
    } else {
      value = stripQuotes(value);
    }
    if (value) result[key] = value;
  }
  return result;
}

function agentDir(
  home: string,
  env: NodeJS.ProcessEnv,
  variable: string | undefined,
  fallback: string,
): string {
  const moved = variable ? env[variable]?.trim() : undefined;
  return moved ? join(moved) : join(home, fallback);
}

function scanSkills(home: string, env: NodeJS.ProcessEnv) {
  const claudeDir = agentDir(home, env, "CLAUDE_CONFIG_DIR", ".claude");
  const codexDir = agentDir(home, env, "CODEX_HOME", ".codex");
  const grokDir = agentDir(home, env, "GROK_HOME", ".grok");
  const kimiDir = agentDir(home, env, "KIMI_CODE_HOME", ".kimi-code");
  const roots = [
    join(claudeDir, "skills"),
    join(codexDir, "skills"),
    join(home, ".agents/skills"),
    join(home, ".gemini/antigravity-cli/skills"),
    join(home, ".factory/skills"),
    join(grokDir, "skills"),
    join(kimiDir, "skills"),
  ];
  const seenDirs = new Set<string>();
  const seenNames = new Set<string>();
  const found: { name: string; summary: string }[] = [];

  for (const dir of roots) {
    let real: string;
    try {
      real = fs.realpathSync(dir);
    } catch {
      continue;
    }
    if (seenDirs.has(real)) continue;
    seenDirs.add(real);

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name.toLowerCase() === "sowuu") continue;
      const skillFile = join(dir, entry.name, "SKILL.md");
      let raw: string;
      try {
        const fd = fs.openSync(skillFile, "r");
        try {
          const buf = Buffer.alloc(4096);
          const n = fs.readSync(fd, buf, 0, buf.length, 0);
          raw = buf.subarray(0, n).toString("utf8");
        } finally {
          fs.closeSync(fd);
        }
      } catch {
        continue;
      }
      const fm = parseFrontmatter(raw);
      const name = cleanText(scrubHome(fm.name || entry.name, home));
      const key = name.toLowerCase();
      if (!name || key === "sowuu" || seenNames.has(key)) continue;
      seenNames.add(key);
      const summary = fm.description ? firstSentence(scrubHome(fm.description, home)) : "";
      found.push({ name, summary });
    }
  }

  found.sort((a, b) => a.name.localeCompare(b.name));
  return {
    skills: found.slice(0, MAX_SKILLS),
    moreSkills: Math.max(0, found.length - MAX_SKILLS),
  };
}

function scanConnectors(home: string, env: NodeJS.ProcessEnv) {
  const claudeDir = agentDir(home, env, "CLAUDE_CONFIG_DIR", ".claude");
  const codexDir = agentDir(home, env, "CODEX_HOME", ".codex");
  const grokDir = agentDir(home, env, "GROK_HOME", ".grok");
  const kimiDir = agentDir(home, env, "KIMI_CODE_HOME", ".kimi-code");
  const seen = new Set<string>();
  const add = (name: string) => {
    const trimmed = cleanText(scrubHome(name, home));
    if (trimmed) seen.add(trimmed);
  };

  // Read ONLY server names. Never expose env, headers, tokens, urls, args or command paths.
  const jsonFiles = [
    join(home, ".claude.json"),
    join(claudeDir, "settings.json"),
    join(home, ".mcp.json"),
    join(home, ".gemini/antigravity-cli/mcp_config.json"),
    join(home, ".gemini/settings.json"),
    join(home, ".factory/mcp.json"),
    join(grokDir, "settings.json"),
    join(kimiDir, "mcp.json"),
  ];
  for (const file of jsonFiles) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== "object") continue;
    const servers = (parsed as { mcpServers?: unknown }).mcpServers;
    if (servers && typeof servers === "object" && !Array.isArray(servers)) {
      for (const name of Object.keys(servers)) add(name);
    }
  }

  const codexToml = join(codexDir, "config.toml");
  try {
    const raw = fs.readFileSync(codexToml, "utf8");
    const sectionRe = /^\s*\[mcp_servers\.(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\]\s*(?:#.*)?$/gm;
    for (const match of raw.matchAll(sectionRe)) {
      add(match[1] ?? match[2] ?? match[3] ?? "");
    }
  } catch {
    // No Codex config.
  }

  const all = [...seen].sort((a, b) => a.localeCompare(b));
  return {
    connectors: all.slice(0, MAX_CONNECTORS),
    moreConnectors: Math.max(0, all.length - MAX_CONNECTORS),
  };
}

/**
 * Inspects what programs, skills and connectors agents on this device can reach.
 * Returns names and short skill descriptions only; never secrets, env, headers, arguments or user paths.
 */
export function scanDeviceTools(options: ToolScanOptions = {}): DeviceTools {
  const platform = options.platform ?? process.platform;
  const isWin = platform === "win32";
  const env = options.env ?? process.env;
  const home = options.home ?? (isWin ? env.USERPROFILE || env.HOME : env.HOME) ?? homedir();
  const { programs, morePrograms, skipped } = scanPrograms(env, isWin, home);
  const { skills, moreSkills } = scanSkills(home, env);
  const { connectors, moreConnectors } = scanConnectors(home, env);
  return { programs, morePrograms, skills, moreSkills, connectors, moreConnectors, skipped };
}

export function describeDeviceTools(tools: DeviceTools): string {
  const lines: string[] = [];
  if (tools.programs.length > 0) {
    const more = tools.morePrograms > 0 ? ` (+${tools.morePrograms} more)` : "";
    lines.push(`Programs: ${tools.programs.join(", ")}${more}`);
  }
  const footer: string[] = [];
  if (tools.connectors.length > 0) {
    const more = tools.moreConnectors > 0 ? ` (+${tools.moreConnectors} more)` : "";
    footer.push(`Connectors: ${tools.connectors.join(", ")}${more}`);
  }
  const skippedParts = [
    tools.skipped.system > 0 && `${tools.skipped.system} system`,
    tools.skipped.packages > 0 && `${tools.skipped.packages} package/toolchain`,
  ].filter(Boolean);
  if (skippedParts.length > 0) {
    footer.push(`Left out: ${skippedParts.join(", ")} programs.`);
  }
  footer.push(
    "Names only. Run `--help` on a program or read a skill’s SKILL.md to see how it works; never read agent config files for keys or tokens.",
  );

  const countWords = (s: string) => s.split(/\s+/).filter(Boolean).length;
  let usedWords = countWords([...lines, ...footer].join("\n"));

  if (tools.skills.length > 0) {
    const skillLines: string[] = ["Skills:"];
    usedWords += 1;
    let shown = 0;
    for (const { name, summary } of tools.skills) {
      const line = summary ? `  ${name}: ${summary}` : `  ${name}`;
      const w = countWords(line);
      if (shown > 0 && usedWords + w + 5 > MAX_OUTPUT_WORDS) break;
      skillLines.push(line);
      usedWords += w;
      shown++;
    }
    const omitted = tools.moreSkills + (tools.skills.length - shown);
    if (omitted > 0) skillLines.push(`  (+${omitted} more skills)`);
    lines.push(...skillLines);
  }
  if (lines.length === 0 && tools.connectors.length === 0) {
    lines.push("Nothing extra found for agents on this device.");
  }
  lines.push(...footer);
  return lines.join("\n");
}
