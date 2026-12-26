/** Fixed colours for official kinds, so that a kind looks the same everywhere and on every device. */
const COLORS: Record<string, string> = {
  "agent-session": "var(--series-1)",
  todo: "var(--series-2)",
  note: "var(--series-3)",
  project: "var(--series-4)",
};

/** `codex` in `agent-session/codex` has the colour of `agent-session`. */
export function kindColor(type: string): string {
  const [kind = ""] = type.split("/");
  const known = COLORS[kind];
  if (known) return known;
  const sum = Array.from(kind).reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 997, 7);
  return `var(--series-${5 + (sum % 2)})`;
}

export const STATUS_COLOR: Record<string, string> = {
  open: "var(--faint)",
  doing: "var(--series-3)",
  done: "var(--ok)",
  canceled: "var(--faint)",
  active: "var(--ok)",
  archived: "var(--faint)",
};

/** What people read instead of the stored value. English, for `t`. */
export const STATUS_NAME: Record<string, string> = {
  open: "Open",
  doing: "In progress",
  done: "Done",
  canceled: "Canceled",
  active: "Active",
  archived: "Archived",
};

export const isStatus = (value: unknown): value is string =>
  typeof value === "string" && value in STATUS_COLOR;
