import type { Fields } from "@sowuu/sdk";
import type { UiHost } from "@sowuu/sdk/ui";
import { getContext, setContext } from "svelte";

/** Where a form finds the content that one of its fields can refer to. */
export interface Content extends Pick<UiHost, "list" | "onChange" | "act"> {
  /** What a new resource of this type needs, if people can create one from a form. */
  creation?(type: string): { title: string; input: Fields } | undefined;
}

/** `fromSvelte` puts the host of an extension here, and the app its own. */
export const CONTENT = Symbol("content");

export const provideContent = (content: Content): Content => setContext(CONTENT, content);

export function useContent(): Content {
  const content = getContext<Content | undefined>(CONTENT);
  if (content) return content;
  throw new Error("A form with a `resource` field needs a page that was made with `fromSvelte`");
}
