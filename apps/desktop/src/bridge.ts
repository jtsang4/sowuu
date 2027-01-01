import type { Client, CoreEvent } from "@sowuu/core/ipc";

/** How the app looks on this device. */
export interface Preferences {
  language: "system" | "en" | "zh-CN";
  appearance: "system" | "light" | "dark";
  /** Of the whole window. 1 is the normal size. */
  scale: number;
}

/** What the window can ask of the app. Everything else goes through the core's own methods. */
export interface Bridge {
  platform: NodeJS.Platform;
  /** The command line program that comes with the app. */
  cli: string;
  /** When the page was loaded. An event tells about changes. */
  preferences: Preferences;
  /** The language in effect, such as `zh-CN`. The page is loaded again when it changes. */
  locale: string;
  /** Identifies this SOWUU_HOME on this computer, empty for the default one. */
  home: string;
  prefer(change: Partial<Preferences>): Promise<void>;
  /** `null`: this copy of the app cannot start with the system, because it is not installed. */
  startsWithSystem(): Promise<boolean | null>;
  setStartsWithSystem(on: boolean): Promise<void>;
  /** Whether a new terminal finds `sowuu`. `null`: this copy of the app does not take care of that. */
  inTerminal(): Promise<boolean | null>;
  /** The newest version that people can download. */
  newestVersion(): Promise<{ version: string; url: string }>;
  /** Shows the file in which the background process writes what it does. */
  showLog(): Promise<void>;
  call<M extends keyof Client>(
    method: M,
    ...params: Parameters<Client[M]>
  ): Promise<Awaited<ReturnType<Client[M]>>>;
  onEvent(callback: (event: AppEvent) => void): () => void;
  /** `new`: this device has not been set up. */
  state(): Promise<AppState>;
  /** What `sowuu dev open` or `sowuu dev shot` wants to see: a resource, or a page of an extension. */
  target(): Promise<string | null>;
  setUp(request: SetUpRequest): Promise<void>;
  chooseDirectory(): Promise<string | null>;
  openPath(path: string): Promise<void>;
  /** Opens a directory for the user to put something in, and makes it if it is not there yet. */
  openPlace(path: string): Promise<void>;
  openLink(url: string): Promise<void>;
  copy(text: string): Promise<void>;
}

export type AppEvent =
  | CoreEvent
  | { type: "state"; state: AppState }
  | { type: "preferences"; preferences: Preferences }
  /** From the menu of the system. */
  | { type: "settings" }
  /** From a notification. */
  | { type: "open"; uris: string[] };

export type AppState =
  | { phase: "new"; defaultRoot: string; defaultName: string }
  | { phase: "starting" }
  | { phase: "ready" }
  | { phase: "failed"; message: string };

export interface SetUpRequest {
  root: string;
  name: string;
  /** Joins the user's other devices instead of starting empty. */
  invite?: string;
  /** Joins with a server address and recovery code instead of an invitation. */
  recovery?: { server: string; code: string };
}

declare global {
  interface Window {
    sowuu: Bridge;
  }
}
