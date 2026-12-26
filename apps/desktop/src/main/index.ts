import { existsSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";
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
  net,
  protocol,
  shell,
} from "electron";
import type { AppEvent, SetUpRequest } from "../bridge.ts";
import { COMMAND, CoreConnection, home } from "./core.ts";

/** Serves attachments of resources, so that images show without giving the window file access. */
const FILES = "sowuu-file";

protocol.registerSchemesAsPrivileged([
  { scheme: FILES, privileges: { standard: true, stream: true } },
]);

let window: BrowserWindow | null = null;
const send = (event: AppEvent) => window?.webContents.send("event", event);
const core = new CoreConnection(send, (state) => send({ type: "state", state }));

function createWindow(): void {
  window = new BrowserWindow({
    width: 1240,
    height: 800,
    minWidth: 760,
    minHeight: 480,
    show: false,
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    trafficLightPosition: { x: 16, y: 18 },
    webPreferences: {
      preload: join(import.meta.dirname, "../preload/index.cjs"),
      sandbox: true,
      additionalArguments: [`--sowuu-cli=${COMMAND}`],
    },
  });
  window.once("ready-to-show", () => window?.show());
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
  if (!root || !existsSync(path)) return null;
  const [real, base] = [realpathSync(path), realpathSync(root)];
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
  const allowed = contextPath(path);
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
