export interface Toast {
  id: number;
  text: string;
  kind: "info" | "error";
  undo?: () => void;
}

export const toasts = $state<{ list: Toast[] }>({ list: [] });
let next = 0;

export function dismiss(id: number): void {
  toasts.list = toasts.list.filter((toast) => toast.id !== id);
}

/** A short message at the bottom of the window. */
export function toast(text: string, options: { kind?: Toast["kind"]; undo?: () => void } = {}) {
  const { kind = "info", undo } = options;
  const id = next++;
  toasts.list = [...toasts.list.slice(-2), { id, text, kind, undo }];
  setTimeout(() => dismiss(id), kind === "error" || undo ? 8000 : 2500);
}
