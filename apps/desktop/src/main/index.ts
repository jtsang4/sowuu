import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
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

/** What `sowuu dev shot` asks for. It gets a picture, and the user sees no window. */
interface Shot {
  target: string;
  file: string;
  width: number;
  height: number;
  dark: boolean;
}
const shot = process.env.SOWUU_SHOT ? (JSON.parse(process.env.SOWUU_SHOT) as Shot) : null;
if (shot) nativeTheme.themeSource = shot.dark ? "dark" : "light";

let window: BrowserWindow | null = null;
const send = (event: AppEvent) => window?.webContents.send("event", event);
const core = new CoreConnection(send, (state) => send({ type: "state", state }));

function createWindow(): void {
  window = new BrowserWindow({
    width: 1240,
    height: 800,
    ...(shot ? { width: shot.width, height: shot.height, useContentSize: true } : lastPlace()),
    minWidth: shot ? 300 : 760,
    minHeight: shot ? 200 : 480,
    show: false,
    // Until the page is there. The same as `--frame`.
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#08090c" : "#eef0f4",
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    trafficLightPosition: { x: 16, y: 18 },
    webPreferences: {
      preload: join(import.meta.dirname, "../preload/index.cjs"),
      sandbox: true,
      additionalArguments: [`--sowuu-cli=${COMMAND}`],
      backgroundThrottling: !shot,
    },
  });
  if (!shot) window.once("ready-to-show", () => window?.show());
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

/** Waits until the target is there and nothing moves any more, then prints the result for the caller. */
async function takeShot({ target, file }: Shot, { webContents }: BrowserWindow): Promise<void> {
  const errors: string[] = [];
  webContents.on("console-message", ({ level, message }) => {
    if (level === "error") errors.push(message);
  });
  // An empty mark means that the target does not exist.
  const read = `(() => {
    const main = document.querySelector("[data-shown]");
    const { shown = null, pages = "" } = main?.dataset ?? {};
    return { shown, pages, text: main?.innerText ?? "" };
  })()`;
  let [text, same, exists] = ["", 0, true];
  const end = Date.now() + 15_000;
  for (;;) {
    await sleep(200);
    const now = (await webContents.executeJavaScript(read)) as Record<string, string | null>;
    if (now.shown === "") {
      exists = false;
      errors.unshift(`There is no "${target}".${now.pages ? ` Pages: ${now.pages}` : ""}`);
      break;
    }
    same = now.shown === target && now.text === text ? same + 1 : 0;
    text = now.text ?? "";
    if (same === 4) break;
    if (Date.now() > end) {
      errors.unshift(`"${target}" did not appear, or it keeps changing`);
      break;
    }
  }
  // Without a target, it can end before the window has drawn anything.
  if (exists) {
    try {
      const picture = await webContents.capturePage(undefined, { stayHidden: true });
      writeFileSync(file, picture.toPNG());
    } catch (error) {
      errors.push(`The picture failed: ${(error as Error).message}`);
    }
  }
  process.stdout.write(`SOWUU-SHOT ${JSON.stringify({ text, errors })}\n`, () => app.exit(0));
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
handle("target", () => shot?.target ?? process.env.SOWUU_SHOW ?? null);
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
    if (shot) app.dock?.hide();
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
    if (shot && window) void takeShot(shot, window);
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
