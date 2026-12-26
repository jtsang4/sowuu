export type SettingsSection = "sources" | "extensions" | "sync" | "device";

/** Where the user is. Only `browse` has a list beside the page. */
export type View =
  | { name: "home" }
  | { name: "browse"; prefix: string; uri: string | null }
  | { name: "page"; id: string }
  | { name: "settings"; section: SettingsSection };

class Navigation {
  #stack = $state.raw<View[]>([{ name: "home" }]);
  #at = $state(0);

  readonly view = $derived(this.#stack[this.#at] as View);
  readonly canGoBack = $derived(this.#at > 0);
  readonly canGoForward = $derived(this.#at < this.#stack.length - 1);

  go(view: View): void {
    const kept = this.#stack.slice(0, this.#at + 1).slice(-50);
    this.#stack = [...kept, view];
    this.#at = kept.length;
  }

  move(by: number): void {
    this.#at = Math.min(this.#stack.length - 1, Math.max(0, this.#at + by));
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
    this.go({ name: "browse", prefix, uri: `sowuu://${path}` });
  };
}

export const navigation = new Navigation();
