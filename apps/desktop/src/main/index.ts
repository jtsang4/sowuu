import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { readConfig } from "@sowuu/core/config";
import { call, isRemoteMethod } from "@sowuu/core/ipc";
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  net,
  protocol,
  screen,
  shell,
} from "electron";
import type { AppEvent, SetUpRequest } from "../bridge.ts";
import { COMMAND, CoreConnection, home } from "./core.ts";

/** Serves attachments of resources, so that images show without giving the window file access. */
const FILES = "sowuu-file";

protocol.registerSchemesAsPrivileged([
  { scheme: FILES, privileges: { standard: true, stream: true } },
]);

/** Where the window was when it was closed. */
const PLACE = join(app.getPath("userData"), "window.json");

function lastPlace(): Partial<Electron.Rectangle> {
  try {
    const place = JSON.parse(readFileSync(PLACE, "utf8")) as Electron.Rectangle;
    const { x, y, width, height } = screen.getDisplayMatching(place).workArea;
    const visible = place.x < x + width - 80 && place.x + place.width > x + 80;
    return visible && place.y >= y && place.y < y + height - 80 ? place : {};
  } catch {
    return {};
  }
}

let window: BrowserWindow | null = null;
const send = (event: AppEvent) => window?.webContents.send("event", event);
const core = new CoreConnection(send, (state) => send({ type: "state", state }));

function createWindow(): void {
  window = new BrowserWindow({
    width: 1240,
    height: 800,
    ...lastPlace(),
    minWidth: 760,
    minHeight: 480,
    show: false,
    // Until the page is there. The same as `--frame`.
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#08090c" : "#eef0f4",
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    trafficLightPosition: { x: 16, y: 18 },
    webPreferences: {
      preload: join(import.meta.dirname, "../preload/index.cjs"),
      sandbox: true,
      additionalArguments: [`--sowuu-cli=${COMMAND}`],
    },
  });
  window.once("ready-to-show", () => window?.show());
  window.on("close", () => {
    if (window) writeFileSync(PLACE, JSON.stringify(window.getNormalBounds()));
  });
  window.on("closed", () => (window = null));
  const { webContents } = window;
  // The window shows only this app. Text pulled from elsewhere must not navigate it.
  webContents.on("will-navigate", (event) => event.preventDefault());
  webContents.setWindowOpenHandler(({ url }) => {
    openLink(url);
    return { action: "deny" };
  });
  const dev = process.env.ELECTRON_RENDERER_URL;
  if (dev) void window.loadURL(dev);
  else void window.loadFile(join(import.meta.dirname, "../renderer/index.html"));
}

function openLink(url: string): void {
  if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url);
}

function contextPath(path: string): string | null {
  const root = readConfig(home)?.root;
  return root ? pathWithin(root, path) : null;
}

function pathWithin(dir: string, path: string): string | null {
  if (!existsSync(dir) || !existsSync(path)) return null;
  const [real, base] = [realpathSync(path), realpathSync(dir)];
  return real === base || real.startsWith(base + sep) ? real : null;
}

function handle(channel: string, run: (...args: never[]) => unknown): void {
  ipcMain.handle(channel, async (event, ...args) => {
    if (event.senderFrame !== window?.webContents.mainFrame) return { error: "Not allowed" };
    try {
      return { value: await run(...(args as never[])) };
    } catch (error) {
      return { error: (error as Error).message };
    }
  });
}

handle("call", (method: string, params: unknown) => {
  if (!isRemoteMethod(method)) throw new Error(`Unknown method: ${method}`);
  return call(home, method, params);
});
handle("state", () => core.state);
handle("setUp", (request: SetUpRequest) => core.setUp(request));
handle("chooseDirectory", async () => {
  const options = { properties: ["openDirectory", "createDirectory"] as const };
  const { filePaths } = await dialog.showOpenDialog(window!, {
    properties: [...options.properties],
  });
  return filePaths[0] ?? null;
});
handle("openPath", (path: string) => {
  // What a problem is about may not be on this disk. Then its directory shows where it would be.
  while (!existsSync(path) && dirname(path) !== path) path = dirname(path);
  const allowed = contextPath(path) ?? pathWithin(join(home, "saved-edits"), path);
  if (allowed) shell.showItemInFolder(allowed);
});
handle("openLink", openLink);
handle("copy", (text: string) => clipboard.writeText(text));

if (app.requestSingleInstanceLock()) {
  app.on("second-instance", () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  void app.whenReady().then(() => {
    protocol.handle(FILES, (request) => {
      const { root } = readConfig(home) ?? {};
      const url = new URL(request.url);
      const path = root && contextPath(join(root, url.host, decodeURIComponent(url.pathname)));
      return path ? net.fetch(pathToFileURL(path).href) : new Response(null, { status: 404 });
    });
    if (process.platform === "darwin") {
      Menu.setApplicationMenu(
        Menu.buildFromTemplate([
          { role: "appMenu" },
          { role: "editMenu" },
          { role: "viewMenu" },
          { role: "windowMenu" },
        ]),
      );
    } else Menu.setApplicationMenu(null);
    createWindow();
    void core.start();
    app.on("activate", () => {
      if (!window) createWindow();
    });
  });
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
} else {
  app.quit();
}
