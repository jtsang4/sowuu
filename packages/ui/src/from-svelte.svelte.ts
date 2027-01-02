import type { Mount } from "@sowuu/sdk/ui";
import { mount, unmount } from "svelte";
import type { Component } from "svelte";
import { CONTENT } from "./content.ts";
import { SUBJECT } from "./subject.ts";

/** Makes a Svelte component usable as an extension's page or viewer. */
export function fromSvelte<P extends Record<string, unknown>>(component: Component<P>): Mount<P> {
  return (target, initial) => {
    const props: P = $state({ ...initial });
    const context = new Map<unknown, unknown>([[CONTENT, initial.host]]);
    const subjectId = target.closest<HTMLElement>("[data-subject]")?.dataset.subject;
    if (subjectId) context.set(SUBJECT, { id: subjectId });
    const app = mount(component, { target, props, context });
    return {
      update: (next) => void Object.assign(props, next),
      destroy: () => void unmount(app),
    };
  };
}
