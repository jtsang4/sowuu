import { call } from "@sowuu/core/ipc";
import type { Client } from "@sowuu/core/ipc";
import { app, Notification, powerMonitor } from "electron";
import { home } from "./core.ts";

type Answer = Awaited<ReturnType<Client["notifyHere"]>>;

/** An unpackaged app delivers to its test only. */
function showInSystem(
  { title, text }: NonNullable<Answer["show"]>,
  on: { onclick: () => void; onfailure: () => void },
): () => void {
  const body = text.slice(0, 320);
  if (!app.isPackaged) {
    const closing = new AbortController();
    (app as NodeJS.EventEmitter).emit("sowuu-notification", { title, body }, on, closing.signal);
    return () => closing.abort();
  }
  const notification = new Notification({ title, body });
  notification.on("click", on.onclick);
  notification.on("failed", on.onfailure);
  notification.show();
  return () => notification.close();
}

export function watchNotifications(open: (uris: string[]) => void) {
  const shown = new Map<string, () => void>();
  let looking = false;
  async function look() {
    if (looking) return;
    looking = true;
    try {
      const inUse = powerMonitor.getSystemIdleState(5 * 60) === "active";
      const { show, waiting } = (await call(home, "notifyHere", { inUse })) as Answer;
      for (const [revision, close] of shown) {
        if (waiting.includes(revision)) continue;
        shown.delete(revision);
        close();
      }
      if (!show) return;
      const { uris, revisions } = show;
      const first = revisions[0]!;
      const onclick = () => {
        open(uris);
        void call(home, "seen", { revisions: [first] }).catch(() => {});
      };
      const onfailure = () => {
        shown.delete(first);
        void call(home, "notifyFailed", { revisions }).catch(() => {});
      };
      try {
        shown.set(first, showInSystem(show, { onclick, onfailure }));
      } catch {
        onfailure();
      }
    } catch {
      // The background process may still be starting.
    } finally {
      looking = false;
    }
  }
  setInterval(() => void look(), 30_000).unref();
  return look;
}
