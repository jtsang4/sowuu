import type { Client } from "@sowuu/core/ipc";

/** A resource with everything the core knows about it. */
export type FullResource = NonNullable<Awaited<ReturnType<Client["read"]>>>;

export const isImage = (path: string) => /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(path);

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
      if (images.some((image) => image.complete && !image.naturalWidth)) report("failed");
      else report(images.every((image) => image.complete) ? "ready" : "loading");
    }
    const observer = new MutationObserver(check);
    observer.observe(element, {
      childList: true,
      subtree: true,
      attributeFilter: ["src", "srcset"],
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
