import type { Client, CoreEvent } from "@sowuu/core/ipc";

/** What the window can ask of the app. Everything else goes through the core's own methods. */
export interface Bridge {
  platform: NodeJS.Platform;
  /** The command line program that comes with the app. */
  cli: string;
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
  openLink(url: string): Promise<void>;
  copy(text: string): Promise<void>;
}

export type AppEvent = CoreEvent | { type: "state"; state: AppState };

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
}

declare global {
  interface Window {
    sowuu: Bridge;
  }
}
