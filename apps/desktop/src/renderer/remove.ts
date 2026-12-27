import { t } from "@sowuu/ui";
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
