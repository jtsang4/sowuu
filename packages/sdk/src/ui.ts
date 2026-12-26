import type { ComponentType, ReactNode } from "react";
import type { Resource, ResourceSummary, Values } from "./index.ts";

/** Host services available to extension UI. All of them go through the local core. */
export interface UiHost {
  list(prefix: string): Promise<ResourceSummary[]>;
  read(uri: string): Promise<Resource | null>;
  act(target: string, action: string, input?: Values): Promise<{ uri: string; message?: string }>;
  open(uri: string): void;
  /** Runs the callback when resources below a prefix change. Returns an unsubscribe function. */
  onChange(prefix: string, callback: () => void): () => void;
}

export interface UiContext {
  page(page: { id: string; title: string; component: ComponentType<{ host: UiHost }> }): void;
  viewer(viewer: {
    type: string;
    component: ComponentType<{ host: UiHost; resource: Resource; fallback: ReactNode }>;
  }): void;
}

export type UiSetup = (ctx: UiContext) => void;

export function defineUi(setup: UiSetup): UiSetup {
  return setup;
}
