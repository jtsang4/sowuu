import { contextBridge, ipcRenderer } from "electron";
import type { AppEvent, Bridge, Preferences } from "../bridge.ts";

/** Electron wraps errors from the app in its own words. Only the message is meant for people. */
async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  const answer = (await ipcRenderer.invoke(channel, ...args)) as { value: T } | { error: string };
  if ("error" in answer) throw new Error(answer.error);
  return answer.value;
}

const { preferences, locale, home } = ipcRenderer.sendSync("look") as {
  preferences: Preferences;
  locale: string;
  home: string;
};

const bridge: Bridge = {
  platform: process.platform,
  cli: process.argv.find((arg) => arg.startsWith("--sowuu-cli="))?.slice(12) ?? "sowuu",
  preferences,
  locale,
  home,
  prefer: (change) => invoke("prefer", change),
  startsWithSystem: () => invoke("startsWithSystem"),
  setStartsWithSystem: (on) => invoke("setStartsWithSystem", on),
  inTerminal: () => invoke("inTerminal"),
  newestVersion: () => invoke("newestVersion"),
  showLog: () => invoke("showLog"),
  call: (method, ...params) => invoke("call", method, params[0]),
  onEvent(callback) {
    const listener = (_: unknown, event: AppEvent) => callback(event);
    ipcRenderer.on("event", listener);
    return () => ipcRenderer.off("event", listener);
  },
  state: () => invoke("state"),
  target: () => invoke("target"),
  setUp: (request) => invoke("setUp", request),
  chooseDirectory: () => invoke("chooseDirectory"),
  openPath: (path) => invoke("openPath", path),
  openPlace: (path) => invoke("openPlace", path),
  openLink: (url) => invoke("openLink", url),
  copy: (text) => invoke("copy", text),
};

contextBridge.exposeInMainWorld("sowuu", bridge);
