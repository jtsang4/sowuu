import { call } from "@sowuu/core/ipc";
import type { Client } from "@sowuu/core/ipc";
import { app, Notification, powerMonitor } from "electron";
import { home } from "./core.ts";

type Answer = Awaited<ReturnType<Client["notifyHere"]>>;
type Message = NonNullable<Answer["show"]>;
interface Shown {
  message: Message;
  close(): void;
}
interface Handlers {
  onclick(): void;
  onfailure(error: string): void;
}

/** Somebody who touched nothing for longer does not see what appears for a moment. */
const IN_USE = 5 * 60;

/**
 * Hands it to the system. Everything else is the same in a copy that is not installed, which only says it to whoever
 * tests it: macOS refuses notifications of an app without a signature, and nobody wants them from a test.
 */
function showInSystem({ title, until, text }: Message, on: Handlers): () => void {
  const body = text ? `${until}\n${text.slice(0, 300)}` : until;
  if (!app.isPackaged) {
    const closing = new AbortController();
    (app as NodeJS.EventEmitter).emit("sowuu-notification", { title, body }, on, closing.signal);
    return () => closing.abort();
  }
  const notification = new Notification({ title, body });
  notification.on("click", () => on.onclick());
  notification.on("failed", (_, error) => on.onfailure(error));
  notification.show();
  return () => notification.close();
}

/** Says on this computer what Sowuu wants to say, while the app runs and somebody is there. */
export class Notifier {
  readonly #open: (uris: string[]) => void;
  /** Without these, a click would reach nobody. */
  readonly #shown = new Set<Shown>();
  #looking = false;

  /** `open` shows the person what it was about. */
  constructor(open: (uris: string[]) => void) {
    this.#open = open;
    setInterval(() => void this.look(), 30_000);
  }

  async look(): Promise<void> {
    if (this.#looking) return;
    this.#looking = true;
    try {
      const inUse = powerMonitor.getSystemIdleState(IN_USE) === "active";
      const { show, waiting } = (await call(home, "notifyHere", { inUse })) as Answer;
      for (const shown of this.#shown) {
        if (shown.message.uris.some((uri) => waiting.includes(uri))) continue;
        this.#shown.delete(shown);
        shown.close();
      }
      if (show) this.#show(show);
    } catch {
      // The background process is starting, or from before an update. The next look finds it.
    } finally {
      this.#looking = false;
    }
  }

  #show(message: Message): void {
    const { uris } = message;
    const shown: Shown = { message, close: () => {} };
    this.#shown.add(shown);
    shown.close = showInSystem(message, {
      onclick: () => {
        this.#open(uris);
        void call(home, "seen", { uris }).catch(() => {});
      },
      onfailure: (error) => {
        this.#shown.delete(shown);
        void call(home, "notifyFailed", { uris, error }).catch(() => {});
      },
    });
  }
}
