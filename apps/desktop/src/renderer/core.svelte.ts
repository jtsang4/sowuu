import type { Client } from "@sowuu/core/ipc";
import { BUILT_IN, CANNOT_ACT, FROM_NPM, NOT_RESPONDING, NOT_RUNNING } from "@sowuu/core/messages";
import { t } from "@sowuu/ui";
import type { AppEvent, AppState, Preferences } from "../bridge.ts";
import { navigation } from "./navigation.svelte.ts";
import { toast } from "./toasts.svelte.ts";
import { inWindow } from "./wording.ts";

type Result<M extends keyof Client> = Awaited<ReturnType<Client[M]>>;
type Input<M extends keyof Client> = Parameters<Client[M]>[0];

export function call<M extends keyof Client>(method: M, params?: Input<M>): Promise<Result<M>> {
  return window.sowuu.call(method, ...([params] as Parameters<Client[M]>));
}

/** Answers that change with the content. All others change with the status. */
const CONTENT = new Set<string>([
  "list",
  "groups",
  "overview",
  "search",
  "about",
  "changes",
  "countOf",
  "filters",
  "read",
  "readFile",
  "history",
  "compare",
  "deleted",
]);

/** What belongs on the Overview or a page's reminder line changes with status too. */
const BOTH = new Set(["overview", "changes", "read"]);

/** The last answers, so that a view that was open before appears complete at once. */
const recent = new Map<string, unknown>();
function remember(key: string, value: unknown): void {
  recent.delete(key);
  recent.set(key, value);
  if (recent.size > 40) recent.delete(recent.keys().next().value as string);
}

const watchers = new Set<{ method: string; refresh: () => void }>();

class Live<M extends keyof Client> {
  /** `undefined` until the first answer. While new input is answered, the previous answer stays. */
  data = $state.raw<Result<M> | undefined>();
  /** The input that got an answer here, for views where a cached or previous answer would mislead. */
  answered = $state.raw<Input<M> | null>(null);
  /** The last question had no answer. */
  failed = $state(false);
  refresh?: () => void;

  constructor(method: M, input: () => Input<M> | null, every?: number) {
    $effect(() => {
      const params = input();
      this.answered = null;
      if (params === null) return;
      const key = JSON.stringify([method, params]);
      // A previous file or version could make a restore button refer to the wrong text.
      if (recent.has(key) || method === "history" || method === "compare" || method === "readFile")
        this.data = recent.get(key) as Result<M> | undefined;
      let stopped = false;
      let running = false;
      let again = false;
      let retry: ReturnType<typeof setTimeout> | undefined;
      let retryDelay = 1000;
      const refresh = async () => {
        if (running) {
          again = true;
          return;
        }
        running = true;
        try {
          const answer = await call(method, params);
          if (stopped) return;
          clearTimeout(retry);
          retryDelay = 1000;
          remember(key, answer);
          this.data = answer;
          this.answered = params;
          this.failed = false;
        } catch (error) {
          const { message } = error as Error;
          if (!stopped) {
            this.failed = true;
            this.answered = params;
            if (message === NOT_RUNNING || message === NOT_RESPONDING) {
              clearTimeout(retry);
              retry = setTimeout(() => void refresh(), retryDelay);
              retryDelay = Math.min(60_000, retryDelay * 2);
            }
          }
          console.warn(`${method}: ${message}`);
        } finally {
          running = false;
          if (again && !stopped) {
            again = false;
            void refresh();
          }
        }
      };
      const watcher = { method, refresh: () => void refresh() };
      this.refresh = watcher.refresh;
      watchers.add(watcher);
      const timer = every ? setInterval(watcher.refresh, every) : undefined;
      void refresh();
      return () => {
        stopped = true;
        this.refresh = undefined;
        watchers.delete(watcher);
        clearInterval(timer);
        clearTimeout(retry);
      };
    });
  }
}

/** A core method as live data: asked again whenever the core reports a change. `null` waits. */
export function live<M extends keyof Client>(
  method: M,
  input: () => Input<M> | null = () => undefined as Input<M>,
  every?: number,
): Live<M> {
  return new Live(method, input, every);
}

/** What the extension says comes after a beginning that is always the same. */
export function sayError(message: string): string {
  if (message.startsWith(BUILT_IN)) {
    // A command to turn it on is for the command line. Here, the switch is in the list.
    const lines = message.split("\n");
    const say = (start: string) =>
      lines.filter((l) => l.startsWith(start)).map((l) => t(start) + l.slice(start.length));
    return [...say(BUILT_IN), ...say(FROM_NPM)].join(" · ");
  }
  const answered = /^(.+) answered (\d+)\. Try again shortly, or check the server\.$/.exec(message);
  if (answered) {
    return t("{server} answered {status}. Try again shortly, or check the server.", {
      server: answered[1]!,
      status: answered[2]!,
    });
  }
  if (!message.startsWith(CANNOT_ACT)) return t(inWindow(message));
  const reason = t(message.slice(CANNOT_ACT.length));
  return t("This device cannot do it: {reason}", { reason });
}

/**
 * Something the user asked for: `busy` while it runs, and a message when it fails. A form shows
 * `error` beside its fields instead.
 */
export class Task<A extends unknown[]> {
  busy = $state(false);
  error = $state<string | null>(null);
  readonly #run: (...args: A) => Promise<unknown>;
  readonly #inForm: boolean;

  constructor(run: (...args: A) => Promise<unknown>, options: { inForm?: boolean } = {}) {
    this.#run = run;
    this.#inForm = options.inForm ?? false;
  }

  run = async (...args: A): Promise<void> => {
    if (this.busy) return;
    this.busy = true;
    this.error = null;
    try {
      await this.#run(...args);
    } catch (error) {
      this.error = sayError((error as Error).message);
      if (!this.#inForm) toast(this.error, { kind: "error" });
    } finally {
      this.busy = false;
    }
  };
}

type Listener = (uris: string[]) => void;
const listeners = new Set<Listener>();

export function onResourceChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The app starts the background process again, and then the window loads everything anew. */
function forgive(event: PromiseRejectionEvent): void {
  const { message } = (event.reason ?? {}) as Partial<Error>;
  if (message !== NOT_RUNNING) return;
  event.preventDefault();
  console.warn(message);
}

const refreshWhere = (test: (method: string) => boolean) => {
  for (const { method, refresh } of watchers) if (test(method)) refresh();
};

class App {
  state = $state.raw<AppState>({ phase: "starting" });
  preferences = $state.raw<Preferences>(window.sowuu.preferences);

  /** Starts to listen. Returns a function that stops it. */
  follow(): () => void {
    void window.sowuu.state().then((state) => (this.state = state));
    addEventListener("unhandledrejection", forgive);
    const stop = window.sowuu.onEvent((event: AppEvent) => {
      if (event.type === "change") {
        for (const listener of listeners) listener(event.uris);
        refreshWhere((method) => CONTENT.has(method));
      } else if (event.type === "status") {
        refreshWhere((method) => BOTH.has(method) || !CONTENT.has(method));
      } else if (event.type === "preferences") {
        this.preferences = event.preferences;
      } else if (event.type === "settings") {
        navigation.go({ name: "settings", section: "automatic" });
      } else if (event.type === "open") {
        // Several are on the Overview, with what ends first at the top.
        const [only, ...others] = event.uris;
        if (only && others.length === 0) navigation.open(only);
        else navigation.go({ name: "home" });
      } else {
        this.state = event.state;
        if (event.state.phase === "ready") refreshWhere(() => true);
      }
    });
    return () => {
      removeEventListener("unhandledrejection", forgive);
      stop();
    };
  }
}

export const app = new App();
