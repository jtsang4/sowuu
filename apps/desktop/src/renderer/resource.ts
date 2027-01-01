import { INDEX } from "@sowuu/core/names";
import type { FileMatch } from "@sowuu/core/search";
import type { Client } from "@sowuu/core/ipc";
import { t } from "@sowuu/ui";
import { linksIn } from "./links.ts";

/** A resource with everything the core knows about it. */
export type FullResource = NonNullable<Awaited<ReturnType<Client["read"]>>>;

/** The title stands above the text, so the heading it came from is not shown again. */
export function textBelowTitle({ title, body }: { title: string; body: string }): string {
  const [line, heading] = /^\s*#[ \t]+(.+?)[ \t#]*(?:\n|$)/.exec(body) ?? [];
  return line && heading === title ? body.slice(line.length) : body;
}

export type Pictures = "ready" | "loading" | "failed";

/** A viewer can add pictures of its own, even after it has drawn its buttons. */
export function checkPictures(report: (state: Pictures) => void) {
  return (element: HTMLElement) => {
    function check() {
      const images = [...element.querySelectorAll("img")];
      if (
        element.querySelector("[data-missing-picture]") ||
        images.some((image) => image.complete && !image.naturalWidth)
      )
        report("failed");
      else report(images.every((image) => image.complete) ? "ready" : "loading");
    }
    const observer = new MutationObserver(check);
    observer.observe(element, {
      childList: true,
      subtree: true,
      attributeFilter: ["src", "srcset", "data-missing-picture"],
    });
    element.addEventListener("load", check, true);
    element.addEventListener("error", check, true);
    check();
    return () => {
      observer.disconnect();
      element.removeEventListener("load", check, true);
      element.removeEventListener("error", check, true);
    };
  };
}

/** A card and its page show the same text, links and pictures. */
export function markdownOf(
  resource: Pick<FullResource, "title" | "body" | "uri" | "files" | "kind" | "revision">,
  overview = false,
) {
  const { uri, files, kind } = resource;
  return {
    text: textBelowTitle(resource),
    uri,
    authored: kind === "authored",
    revision: resource.revision,
    links: overview || files.length > 1 ? linksIn(uri, files) : undefined,
  };
}

export type Versions = Awaited<ReturnType<Client["history"]>>;

/** What a file is, in a word or two, as far as its name tells. */
export function kindOfFile(file: string): string {
  const [, ending] = /[^/.][^/]*\.([^./]{1,12})$/.exec(file) ?? [];
  return ending ? t("{type} file", { type: ending.toUpperCase() }) : t("File without a known type");
}

export const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** A click can choose any excerpt. The keyboard opens the first. A conflict belongs beside the current file. */
export function matchedFile(matches?: FileMatch[], event?: MouseEvent) {
  if (isMoreMatches(event)) return undefined;
  const at = (event?.target as Element | undefined)?.closest<HTMLElement>("[data-match]")?.dataset
    .match;
  const match = matches?.find((m) => m.path === at) ?? matches?.[0];
  const file = match?.conflict ? match.path.split("/").slice(2).join("/") : match?.path;
  return file === INDEX ? undefined : file;
}

/** Whether the user clicked the "N more in this folder" cue to see every matching file in the folder. */
export const isMoreMatches = (event?: MouseEvent) =>
  (event?.target as Element | undefined)?.closest("[data-more]") !== null &&
  (event?.target as Element | undefined)?.closest("[data-more]") !== undefined;

export function markdownParts(text: string) {
  const [, head = "", body = text] = /^---\n([\s\S]*?)\n---(?:\n|$)([\s\S]*)$/.exec(text) ?? [];
  return { head, body };
}
