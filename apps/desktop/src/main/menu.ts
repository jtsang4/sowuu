import { Menu } from "electron";
import type { MenuItemConstructorOptions } from "electron";
import zh from "../renderer/zh.ts";
import { locale } from "./preferences.ts";

interface Actions {
  settings: () => void;
  /** Bigger, smaller, or the normal size. */
  scale: (step: -1 | 0 | 1) => void;
}

/** Electron names its own entries in English only. */
export function showMenu({ settings, scale }: Actions): void {
  if (process.platform !== "darwin") return Menu.setApplicationMenu(null);
  const chinese: Record<string, string> = locale().startsWith("zh") ? zh : {};
  const t = (text: string) => chinese[text] ?? text;
  const line = { type: "separator" } as const;
  const menus: MenuItemConstructorOptions[] = [
    {
      label: "Sowuu",
      submenu: [
        { role: "about", label: t("About Sowuu") },
        line,
        { label: t("Settings…"), accelerator: "Command+,", click: settings },
        line,
        { role: "services", label: t("Services") },
        line,
        { role: "hide", label: t("Hide Sowuu") },
        { role: "hideOthers", label: t("Hide others") },
        { role: "unhide", label: t("Show all") },
        line,
        { role: "quit", label: t("Quit Sowuu") },
      ],
    },
    {
      label: t("Edit"),
      submenu: [
        { role: "undo", label: t("Undo") },
        { role: "redo", label: t("Redo") },
        line,
        { role: "cut", label: t("Cut") },
        { role: "copy", label: t("Copy") },
        { role: "paste", label: t("Paste") },
        { role: "selectAll", label: t("Select all") },
      ],
    },
    {
      label: t("View"),
      submenu: [
        { role: "reload", label: t("Reload") },
        { role: "toggleDevTools", label: t("Developer tools") },
        line,
        { label: t("Normal size"), accelerator: "Command+0", click: () => scale(0) },
        { label: t("Bigger"), accelerator: "Command+Plus", click: () => scale(1) },
        { label: t("Smaller"), accelerator: "Command+-", click: () => scale(-1) },
        line,
        { role: "togglefullscreen", label: t("Full screen") },
      ],
    },
    {
      role: "windowMenu",
      label: t("Window"),
      submenu: [
        { role: "minimize", label: t("Minimize") },
        { role: "zoom", label: t("Zoom") },
        { role: "close", label: t("Close window") },
        line,
        { role: "front", label: t("Bring all to front") },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(menus));
}
