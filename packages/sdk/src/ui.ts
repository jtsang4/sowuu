import type {
  OverviewCondition,
  Resource,
  ResourceSummary,
  SettingsReader,
  Values,
} from "./index.ts";

/** Host services available to extension UI. All of them go through the local core. */
export interface UiHost {
  /**
   * Resources of a type such as `todo`, or below a prefix such as `personal/todo`.
   * Omits items that are gone at their source (`gone: true`) unless `includeGone` is set.
   */
  list(prefix: string, options?: { includeGone?: boolean }): Promise<ResourceSummary[]>;
  read(uri: string): Promise<Resource | null>;
  /** The text of one of the files of a resource, or null if it is not on this device. */
  readFile(resource: Pick<Resource, "uri" | "revision">, path: string): Promise<string | null>;
  /** `target` is a resource, or a type for the action `create`. */
  act(target: string, action: string, input?: Values): Promise<{ uri: string; message?: string }>;
  /** Deletes a resource. The app tells the user and offers to undo it. */
  remove(uri: string): Promise<void>;
  open(uri: string): void;
  toast(text: string, kind?: "info" | "error"): void;
  /** The settings of this extension. After a change, the app loads its pages again. */
  settings: SettingsReader;
  /** Runs the callback when resources below a prefix change. Returns an unsubscribe function. */
  onChange(prefix: string, callback: () => void): () => void;
}

/**
 * Fills an element of the window, with whatever the extension likes: plain DOM code, or a library.
 * `fromSvelte` from `@sowuu/ui` makes one from a Svelte component. Links to `sowuu://` addresses
 * and websites work without further code.
 */
export type Mount<Props> = (target: HTMLElement, props: Props) => Mounted<Props>;

export interface Mounted<Props> {
  /** Called with new properties. Without it, the element is emptied and mounted again. */
  update?(props: Props): void;
  destroy(): void;
}

export type PageProps = { host: UiHost };

/** Somewhere a link can lead. */
export interface Place {
  href: string;
  /** What tells it apart from others with the same name. */
  label: string;
}

/**
 * Finds what a link means that is no web address. Several places: each of them has this name. None: it leads
 * nowhere, and the text says so. `undefined`: it is about something else, and looks as if nobody had asked.
 */
export type FindLink = (target: string, by: "path" | "name") => Place[] | undefined;

/** How Markdown in this version can refer to other files. */
export interface MarkdownSource {
  uri: string;
  revision?: string;
  authored?: boolean;
  links?: FindLink;
}

export type ViewerProps = {
  host: UiHost;
  resource: Resource;
  /** Pass to Markdown to show the same pictures and links as the page. */
  markdown?: MarkdownSource & { text: string };
  /**
   * Whether the source that this viewer names in `source` is turned on where it is needed. It can still wait for its
   * device. Absent until the app knows it, and without a `source`.
   */
  sourceRuns?: boolean;
  /** True when the viewer is shown inside an Overview card rather than on its own full page. */
  onOverview?: boolean;
  /** Name of the remote computer that asked or runs this item, when it is not this device. */
  sourceDevice?: string;
};

export interface ViewerDefinition {
  type: string;
  mount: Mount<ViewerProps>;
  /** Actions the viewer offers itself, through host.act. */
  actions?: readonly string[];
  /** Frontmatter fields the viewer shows in its own words. */
  fields?: readonly string[];
  /** Offer to turn on one of this extension's sources with its defaults. Only the app can take the click. */
  source?: {
    id: string;
    /** As in `overview`, an unset field does not match unless `null` is listed. */
    when?: OverviewCondition;
    /** Field with the slug of the device where this source is needed. Defaults to this device. */
    device?: string;
  };
}

export interface UiContext {
  /** A page of its own, listed in the sidebar. */
  page(page: { id: string; title: string; mount: Mount<PageProps> }): void;
  /** Shows the text of resources of one type instead of plain Markdown. */
  viewer(viewer: ViewerDefinition): void;
}

export type UiSetup = (ctx: UiContext) => void;

export function defineUi(setup: UiSetup): UiSetup {
  return setup;
}
