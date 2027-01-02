import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import {
  fileNameProblem,
  isResourcePath,
  isSystemPath,
  linkPath,
  URI_PREFIX,
} from "@sowuu/core/names";
import { readConfig } from "@sowuu/core/config";
import { call, isForApp } from "@sowuu/core/ipc";
import { RELEASES } from "@sowuu/core/version";
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  nativeTheme,
  net,
  protocol,
  screen,
  shell,
} from "electron";
import type { AppEvent, Preferences, SetUpRequest } from "../bridge.ts";
import { COMMAND, CoreConnection, home } from "./core.ts";
import { showMenu } from "./menu.ts";
import { watchNotifications } from "./notifications.ts";
import { locale, nextScale, preferences, setPreferences } from "./preferences.ts";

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
if (shot) app.setActivationPolicy?.("prohibited");
let window: BrowserWindow | null = null;
const send = (event: AppEvent) => window?.webContents.send("event", event);
let notify: ReturnType<typeof watchNotifications> | undefined;
const core = new CoreConnection(
  (event) => {
    send(event);
    if (event.type !== "progress") void notify?.();
  },
  (state) => send({ type: "state", state }),
);

/** Something that a part of the system asks for, also when there is no window. */
function show(event: AppEvent): void {
  if (window) {
    if (window.isMinimized()) window.restore();
    window.show();
    send(event);
  } else {
    createWindow();
    window!.webContents.once("did-finish-load", () => send(event));
  }
}

/** The middle of the bar at the top, where macOS puts its buttons. */
const buttonsAt = (scale: number) => ({ x: 16, y: Math.round(26 * scale - 8) });

/** Applies what the user chose about the look. */
function applyPreferences(): void {
  const { appearance, scale } = preferences();
  nativeTheme.themeSource = shot ? (shot.dark ? "dark" : "light") : appearance;
  showMenu({
    settings: () => show({ type: "settings" }),
    scale: (step) => prefer({ scale: nextScale(step) }),
  });
  if (!window) return;
  window.setBackgroundColor(background());
  window.webContents.setZoomFactor(scale);
  if (process.platform === "darwin") window.setWindowButtonPosition(buttonsAt(scale));
}

function prefer(change: Partial<Preferences>): void {
  const before = locale();
  setPreferences(change);
  applyPreferences();
  // Pages of extensions, too, read the language only when they are loaded.
  if (locale() !== before) window?.webContents.reload();
  else send({ type: "preferences", preferences: preferences() });
}

/** Until the page is there. The same as `--frame`. */
const background = () => (nativeTheme.shouldUseDarkColors ? "#08090c" : "#eef0f4");

function createWindow(): void {
  const { scale } = preferences();
  window = new BrowserWindow({
    width: 1240,
    height: 800,
    ...(shot ? { width: shot.width, height: shot.height, useContentSize: true } : lastPlace()),
    minWidth: shot ? 300 : 760,
    minHeight: shot ? 200 : 480,
    show: false,
    backgroundColor: background(),
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    trafficLightPosition: buttonsAt(scale),
    webPreferences: {
      preload: join(import.meta.dirname, "../preload/index.cjs"),
      sandbox: true,
      zoomFactor: scale,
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
  // macOS has a menu for it.
  webContents.on("before-input-event", (event, { type, control, alt, key }) => {
    const step = ({ "=": 1, "+": 1, "-": -1, "0": 0 } as const)[key];
    if (process.platform === "darwin" || type !== "keyDown" || !control || alt) return;
    if (step === undefined) return;
    event.preventDefault();
    prefer({ scale: nextScale(step) });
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
  // A slow computer needs a while to start everything. The caller gives up after a minute.
  const end = Date.now() + 40_000;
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
  if (!isForApp(method)) throw new Error(`Unknown method: ${method}`);
  return call(home, method, params);
});
const homeKey =
  home === resolve(homedir(), ".sowuu")
    ? ""
    : createHash("sha256").update(home).digest("hex").slice(0, 16);
ipcMain.on("look", (event) => {
  event.returnValue = { preferences: preferences(), locale: locale(), home: homeKey };
});
handle("prefer", prefer);
handle("startsWithSystem", () => core.startsWithSystem());
handle("setStartsWithSystem", (on: boolean) => core.setStartsWithSystem(on));
handle("inTerminal", () => core.inTerminal());
handle("newestVersion", async () => {
  try {
    const answer = await net.fetch(RELEASES.replace("github.com/", "api.github.com/repos/"));
    const release = (await answer.json()) as { tag_name: string; html_url: string };
    return { version: release.tag_name.replace(/^v/, ""), url: release.html_url };
  } catch (error) {
    throw new Error("The page with the versions cannot be reached", { cause: error });
  }
});
handle("showLog", () => shell.showItemInFolder(join(home, "logs", "daemon.log")));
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
handle("openPlace", async (path: string) => {
  let above = path;
  while (!existsSync(above) && dirname(above) !== above) above = dirname(above);
  if (!contextPath(above)) return;
  mkdirSync(path, { recursive: true });
  const problem = await shell.openPath(path);
  if (problem) throw new Error(problem);
});
handle("openLink", openLink);
handle("copy", (text: string) => clipboard.writeText(text));

if (app.requestSingleInstanceLock()) {
  app.on("second-instance", () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  // Without the ID of its shortcut, Windows shows no notification. It is the `appId` of the installer.
  if (process.platform === "win32") app.setAppUserModelId("com.skemind.sowuu");
  void app.whenReady().then(() => {
    if (shot) app.dock?.hide();
    protocol.handle(FILES, async (request) => {
      const { root } = readConfig(home) ?? {};
      const url = new URL(request.url);
      const resource = linkPath(URI_PREFIX + url.host + url.pathname);
      const file = url.searchParams.get("file");
      const missing = new Response(null, { status: 404 });
      if (
        !root ||
        !resource ||
        !isResourcePath(resource) ||
        isSystemPath(resource) ||
        !file ||
        fileNameProblem(file)
      )
        return missing;
      const dir = contextPath(join(root, resource));
      const path = dir && pathWithin(dir, join(dir, file));
      if (!path) return missing;
      const image = await net.fetch(pathToFileURL(path).href);
      const type = image.headers.get("content-type");
      if (!type?.startsWith("image/")) return missing;
      return new Response(image.body, {
        headers: {
          "Content-Type": type,
          "Content-Security-Policy": "sandbox; default-src 'none'",
          "X-Content-Type-Options": "nosniff",
        },
      });
    });
    applyPreferences();
    createWindow();
    if (shot && window) void takeShot(shot, window);
    if (!shot) notify = watchNotifications((uris) => show({ type: "open", uris }));
    void core.start();
    // The settings show an error.
    if (!shot) core.inTerminal().catch(() => {});
    app.on("activate", () => {
      if (!window) createWindow();
    });
  });
  app.on("before-quit", () => core.stop());
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
} else {
  app.quit();
}
