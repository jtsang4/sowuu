export type SettingsSection = "general" | "sources" | "extensions" | "sync" | "device";

/** Where the user is. Only `browse` has a list beside the page. */
export type View =
  | { name: "home" }
  | {
      name: "browse";
      prefix: string;
      uri: string | null;
      /** Only what happened on this local date, such as `2027-01-31`. */
      day?: string;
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

  #arrival: string | null = null;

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

  move(by: number): void {
    this.#at = Math.min(this.#stack.length - 1, Math.max(0, this.#at + by));
    this.#remember();
  }

  #remember(): void {
    sessionStorage.setItem(PLACE, JSON.stringify(this.#stack[this.#at]));
  }

  /** Back from a resource to the list it is in. */
  close(): void {
    if (this.view.name === "browse") this.go({ ...this.view, uri: null });
  }

  /** Shows a resource, in the present list if it belongs there. */
  open = (uri: string): void => {
    const path = uri.replace(/^sowuu:\/\//, "").replace(/#.*$/, "");
    const current = this.view.name === "browse" ? this.view.prefix : null;
    const inside = current !== null && (current === "" || path.startsWith(`${current}/`));
    const prefix = inside ? current : path.split("/").slice(0, 2).join("/");
    const target = `sowuu://${path}`;
    this.go({ name: "browse", prefix, uri: target });
    this.#arrival = target;
  };

  /** Whether the user came here from elsewhere, so that the page takes the focus. Asked once. */
  arrived(uri: string): boolean {
    const here = this.#arrival === uri;
    if (here) this.#arrival = null;
    return here;
  }
}

export const navigation = new Navigation();
