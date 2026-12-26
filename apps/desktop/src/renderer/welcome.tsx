import { useState } from "react";
import { useTask } from "./core.ts";
import { t } from "./i18n.ts";
import { Button, cx, inputStyle, Labeled } from "./ui.tsx";

export function Welcome({ root: defaultRoot, name: defaultName }: { root: string; name: string }) {
  const [mode, setMode] = useState<"start" | "join">("start");
  const [root, setRoot] = useState(defaultRoot);
  const [name, setName] = useState(defaultName);
  const [invite, setInvite] = useState("");
  const setUp = useTask(() =>
    window.sowuu.setUp({ root, name, ...(mode === "join" && { invite: invite.trim() }) }),
  );
  return (
    <div className="drag flex h-full items-center justify-center overflow-y-auto bg-side p-8">
      <form
        className="no-drag w-full max-w-md"
        onSubmit={(event) => {
          event.preventDefault();
          setUp.mutate();
        }}
      >
        <h1 className="text-[26px] leading-tight font-semibold tracking-tight">
          {t("Your context, for every agent")}
        </h1>
        <p className="mt-2 text-[15px] leading-relaxed text-muted">
          {t("Sowuu keeps it as ordinary files on this device. Any agent can read and edit them.")}
        </p>
        <div className="mt-8 flex gap-5 border-b border-line text-[14px]" role="tablist">
          {(["start", "join"] as const).map((value) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={mode === value}
              onClick={() => setMode(value)}
              className={cx(
                "-mb-px border-b-2 pb-2",
                mode === value ? "border-accent font-medium" : "border-transparent text-muted",
              )}
            >
              {value === "start" ? t("Start here") : t("Join my other devices")}
            </button>
          ))}
        </div>
        <div className="mt-6 space-y-4">
          {mode === "join" && (
            <Labeled
              label={t("Invitation")}
              hint={t("On a connected device, open Settings, Sync, and choose Add a device.")}
            >
              <textarea
                required
                rows={3}
                value={invite}
                placeholder="sowuu-invite-…"
                onChange={(e) => setInvite(e.target.value)}
                className={cx(inputStyle, "font-mono text-[12px]")}
              />
            </Labeled>
          )}
          <Labeled label={t("Context directory")}>
            <span className="flex gap-2">
              <input
                required
                value={root}
                onChange={(e) => setRoot(e.target.value)}
                className={inputStyle}
              />
              <Button
                className="h-auto"
                onClick={() =>
                  void window.sowuu.chooseDirectory().then((path) => path && setRoot(path))
                }
              >
                {t("Choose…")}
              </Button>
            </span>
          </Labeled>
          <Labeled label={t("Name of this device")}>
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className={inputStyle}
            />
          </Labeled>
        </div>
        <Button kind="primary" type="submit" className="mt-7 h-8 px-4" disabled={setUp.isPending}>
          {setUp.isPending ? t("Setting up…") : mode === "join" ? t("Join") : t("Create")}
        </Button>
      </form>
    </div>
  );
}
