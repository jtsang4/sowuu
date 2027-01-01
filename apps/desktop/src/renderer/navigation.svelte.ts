import { INDEX, legacy, pathOf, URI_PREFIX, uriOf } from "@sowuu/core/names";
import { t } from "@sowuu/ui";
import { toast } from "./toasts.svelte.ts";
import { call, sayError } from "./core.svelte.ts";
import { decoded } from "./links.ts";

export type SettingsSection = "automatic" | "sync" | "device" | "general";

/** Values that fields must have. */
export type Conditions = Record<string, string>;

/** Where the user is. Only `browse` has a list beside the page. */
export type View =
  | { name: "home" }
  | {
      name: "browse";
      prefix: string;
      uri: string | null;
      /** One file of this resource, or a directory in it. */
      file?: string;
      /** Initial search inside a folder's file list, when opened from "N more in this folder". */
      fileQuery?: string;
      /** Only what happened in this period: the first and the last local date, such as `2027-01-31`. */
      from?: string;
      to?: string;
      /** What is searched for in the list. */
      query?: string;
      where?: Conditions;
    }
  | { name: "deleted" }
  | { name: "page"; id: string }
  | { name: "settings"; section: SettingsSection };

/** Another language loads the page again. That must not lead the user away. */
const PLACE = "place";
const lastPlace = (): View => {
  const place = sessionStorage.getItem(PLACE);
  return place ? (JSON.parse(place) as View) : { name: "home" };
};

class Navigation {
  #stack = $state.raw<View[]>([lastPlace()]);
  #at = $state(0);

  #arrival = $state<string | null>(null);

  readonly view = $derived(this.#stack[this.#at] as View);
  readonly canGoBack = $derived(this.#at > 0);
  readonly canGoForward = $derived(this.#at < this.#stack.length - 1);

  go(view: View): void {
    this.#arrival = null;
    const kept = this.#stack.slice(0, this.#at + 1).slice(-50);
    this.#stack = [...kept, view];
    this.#at = kept.length;
    this.#remember();
  }

  /** Changes the present place without a step back to what it was. */
  amend(view: View): void {
    this.#stack = this.#stack.with(this.#at, view);
    this.#remember();
  }

  move(by: number): void {
    this.#at = Math.min(this.#stack.length - 1, Math.max(0, this.#at + by));
    this.#remember();
  }

  #remember(): void {
    sessionStorage.setItem(PLACE, JSON.stringify(this.#stack[this.#at]));
  }

  /** Back from a resource to the list it is in. */
  close(): void {
    if (this.view.name === "browse") this.go({ ...this.view, uri: null, file: undefined });
  }

  /** Shows a resource or a file in one, in the present list if it belongs there. */
  open = (address: string, fileQuery?: string): void => {
    const isLink = address.startsWith(URI_PREFIX);
    const text = isLink ? address.slice(URI_PREFIX.length).replace(/#.*$/, "") : address;
    const path = (isLink ? decoded(text) : text).replace(/\/+$/, "");
    if (legacy(path) && path.split("/").length === 3) return this.#show(path, undefined, fileQuery);
    const { view } = this;
    void call("locate", { path })
      .then((found) => {
        // The user can be elsewhere by now.
        if (this.view !== view) return;
        if (found) this.#show(pathOf(found.uri), found.file, fileQuery);
        else toast(t("This no longer exists"));
      })
      .catch((error: Error) => toast(sayError(error.message), { kind: "error" }));
  };

  #show(path: string, name?: string | null, fileQuery?: string): void {
    const { view } = this;
    const uri = uriOf(path);
    const file = name && name !== INDEX ? name : undefined;
    if (view.name === "browse" && (view.prefix === "" || path.startsWith(`${view.prefix}/`))) {
      this.go({ ...view, uri, file, fileQuery });
    } else {
      this.go({
        name: "browse",
        prefix: path.split("/").slice(0, 2).join("/"),
        uri,
        file,
        fileQuery,
      });
    }
    this.#arrival = `${uri}/${file ?? ""}`;
  }

  /** Whether the user came here from elsewhere, so that the page takes the focus. Asked once. */
  arrived(uri: string, file = ""): boolean {
    const here = this.#arrival === `${uri}/${file}`;
    if (here) this.#arrival = null;
    return here;
  }
}

export const navigation = new Navigation();
