export interface Toast {
  id: number;
  text: string;
  kind: "info" | "error";
  undo?: () => void;
}

export const toasts = $state<{ list: Toast[] }>({ list: [] });
let next = 0;
let held = false;
const timers = new Map<number, { timer: ReturnType<typeof setTimeout> | null; duration: number }>();

export function dismiss(id: number): void {
  const entry = timers.get(id);
  if (entry?.timer) clearTimeout(entry.timer);
  timers.delete(id);
  toasts.list = toasts.list.filter((toast) => toast.id !== id);
}

function schedule(id: number, duration: number) {
  const timer = held ? null : setTimeout(() => dismiss(id), duration);
  timers.set(id, { timer, duration });
}

/** Pause auto-dismiss while a user focuses or points at a toast so Undo never vanishes mid-action. */
export function holdToasts(active: boolean): void {
  if (held === active) return;
  held = active;
  for (const [id, entry] of timers) {
    if (active) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.timer = null;
    } else if (!entry.timer) {
      entry.timer = setTimeout(() => dismiss(id), entry.duration);
    }
  }
}

/** A short message at the bottom of the window. */
export function toast(text: string, options: { kind?: Toast["kind"]; undo?: () => void } = {}) {
  const { kind = "info", undo } = options;
  const id = next++;
  const duration = kind === "error" || undo ? 8000 : 2500;
  toasts.list = [...toasts.list.slice(-2), { id, text, kind, undo }];
  schedule(id, duration);
}
