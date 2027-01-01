import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { Unavailable } from "@sowuu/sdk";
import type { Ended, Start } from "./program.ts";

/**
 * Limited work leaves out the settings of an agent, and with them the provider that the user chose there. Content must
 * not go to another one. So its address and model are taken over, as plain values that cannot name a program. Whatever
 * else a provider needs, such as a key or a program that gets one, is a reason not to start.
 */
export interface Provider {
  /** Addresses and models by the name that the agent has for them. */
  values: Record<string, string>;
  model?: string;
}

export class OtherProvider extends Error {}

const MODEL = /^[\w.:@/[\]-]+$/;
/** No quotes that end the value, and no password or key, because others on the computer can see the arguments. */
const ADDRESS = /^https?:\/\/[\w.:[\]-]+(\/[\w.~%/-]*)?$/;

function plain(name: string, value: unknown): string {
  const text = String(value);
  if ((/model/i.test(name) ? MODEL : ADDRESS).test(text)) return text;
  throw new OtherProvider(name);
}

const TAKEN = /^ANTHROPIC_(BASE_URL|MODEL|SMALL_FAST_MODEL|DEFAULT_[A-Z]+_MODEL)$/;
const ROUTES =
  /^(ANTHROPIC|AWS|GOOGLE|GCLOUD|CLOUD_ML|VERTEX|AZURE)_|^CLAUDE_CODE_(USE|SKIP|OAUTH|API)_|(_PROXY|_BASE_URL|_CA_CERTS|_API_KEY|_AUTH_TOKEN)$/i;
const isOff = (value: unknown) => !value || /^(0|false|no|off)$/i.test(String(value));

interface ClaudeSettings {
  env?: Record<string, unknown>;
  model?: unknown;
  [name: string]: unknown;
}

/** The user's settings count. Those in the context directory could be from anybody who wrote there. */
export async function providerOfClaude(cwd: string): Promise<Provider> {
  const home = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
  const own = await settingsIn(join(home, "settings.json"));
  const values: Record<string, string> = {};
  for (const [name, value] of routesOf(own)) {
    if (!TAKEN.test(name)) throw new OtherProvider(name);
    values[name] = plain(name, value);
  }
  for (const file of ["settings.json", "settings.local.json"]) {
    const [route] = routesOf(await settingsIn(join(cwd, ".claude", file)));
    if (route) throw new OtherProvider(route[0]);
  }
  return { values, model: own.model ? plain("model", own.model) : undefined };
}

async function settingsIn(file: string): Promise<ClaudeSettings> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as ClaudeSettings;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new OtherProvider(file);
  }
}

const routesOf = ({ env = {}, ...others }: ClaudeSettings): [string, unknown][] => [
  ...Object.entries(env).filter(([name, value]) => ROUTES.test(name) && !isOff(value)),
  ...Object.entries(others).filter(
    ([name, value]) => /^(apiKey|aws|gcp)|provider|gateway|modelOverrides/i.test(name) && value,
  ),
];

const READ_CONFIG =
  [
    { id: 1, method: "initialize", params: { clientInfo: { name: "sowuu", version: "1" } } },
    { method: "initialized" },
    { id: 2, method: "config/read", params: { includeLayers: false } },
  ]
    .map((message) => JSON.stringify(message))
    .join("\n") + "\n";

/** Codex reads its own settings, so that nobody here has to understand them. This starts no session. */
export async function providerOfCodex(ask: (start: Start) => Promise<Ended>): Promise<Provider> {
  const { out } = await ask({ args: ["app-server"], input: READ_CONFIG, until: /^\{"id":2,.*\n/m });
  const answer = out.split("\n").find((line) => line.startsWith('{"id":2,')) ?? "{}";
  const { result } = JSON.parse(answer) as { result?: { config?: Record<string, unknown> } };
  if (!result?.config) {
    throw new Unavailable(
      "Codex does not say which provider it uses, so it cannot be limited. Update it",
    );
  }
  const values: Record<string, string> = {};
  let model: string | undefined;
  for (const [name, value] of Object.entries(result.config)) {
    if (!value || (typeof value === "object" && Object.keys(value).length === 0)) continue;
    if (name === "model") model = plain(name, value);
    else if (name === "openai_base_url" || name === "chatgpt_base_url") {
      values[name] = plain(name, value);
    } else if (name === "model_provider" && value === "openai") continue;
    // Providers that are only described there are not in use.
    else if (name === "model_providers" && !("openai" in (value as object))) continue;
    else if (/provider|base_url|gateway|^profile$/i.test(name)) throw new OtherProvider(name);
  }
  return { values, model };
}
