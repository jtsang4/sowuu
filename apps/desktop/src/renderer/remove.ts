import { count, t } from "@sowuu/ui";
import { call, Task } from "./core.svelte.ts";
import { toast } from "./toasts.svelte.ts";

/** Deletes a resource, and offers to undo it for a moment. */
export async function remove(uri: string, onundo?: () => void): Promise<void> {
  const { revision } = await call("remove", { uri, actor: "desktop" });
  if (revision === null) return;
  const undo = new Task(async () => {
    await call("restore", { uri, revision, actor: "desktop" });
    onundo?.();
  });
  toast(t("Deleted"), { undo: () => void undo.run() });
}

export const deletedCount = (n: number) =>
  n === 1 ? t("Deleted 1 resource") : t("Deleted {n} resources", { n: count(n) });

/** The same for many. */
export async function removeAll(uris: string[]): Promise<void> {
  // Some can be gone already, and undoing must not bring those back.
  const { uris: removed } = await call("removeAll", { uris, actor: "desktop" });
  const n = removed.length;
  if (n === 0) return;
  const undo = new Task(() => call("undelete", { uris: removed, actor: "desktop" }));
  toast(deletedCount(n), { undo: () => void undo.run() });
}
