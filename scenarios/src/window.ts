import { _electron } from "playwright";
import type { ElectronApplication, Page } from "playwright";
import type { Version } from "./version.ts";
import type { World } from "./world.ts";

/** Somebody can do something with these. */
const ACTIVE = new Set(
  (
    "button link textbox searchbox combobox checkbox radio switch tab option menuitem menuitemcheckbox " +
    "menuitemradio slider spinbutton treeitem"
  ).split(" "),
);

/** The form of Playwright's snapshot, as far as it is used here. */
export interface Node {
  role?: string;
  name?: string;
  text?: string;
  value?: string;
  ref?: string;
  level?: number;
  disabled?: boolean;
  checked?: boolean | "mixed";
  selected?: boolean;
  pressed?: boolean | "mixed";
  expanded?: boolean;
  box?: { x: number; y: number; width: number; height: number };
  children?: (Node | string)[];
}

export interface View {
  /** What the person gets: text, and a mark for everything that they can use. */
  text: string;
  /** Only what there is to read, a line for each piece, without the menu of the app. */
  reading: string[];
  controls: Map<string, string>;
}

/** Turns a page into what somebody sees of it. What is outside of the window is left away, and said to be there. */
export function describePage(nodes: (Node | string)[], height: number): View {
  const lines: string[] = [];
  const reading: string[] = [];
  const controls = new Map<string, string>();
  let isMore = false;
  const walk = (node: Node | string, depth: number, isMenu: boolean): void => {
    if (typeof node === "string") return write(node, depth, isMenu);
    const { role = "generic", name = "", text = "", value, box, children = [] } = node;
    if (box && box.height > 0 && (box.y >= height - 4 || box.y + box.height <= 0)) {
      if (box.y >= height - 4) isMore = true;
      return;
    }
    if (ACTIVE.has(role)) {
      const states = [
        node.checked !== undefined && (node.checked ? "checked" : "not checked"),
        node.selected && "selected",
        node.pressed && "on",
        node.expanded && "open",
        node.disabled && "disabled",
      ].filter(Boolean);
      const content = value ?? (text && text !== name ? text : "");
      const isField = ["textbox", "searchbox", "combobox", "spinbutton"].includes(role);
      const shown = [
        `[${node.ref}]`,
        role,
        `"${name}"`,
        isField && `contains "${content}"`,
        states.length > 0 && `(${states.join(", ")})`,
      ];
      const label = shown.slice(1).filter(Boolean).join(" ");
      if (node.ref) controls.set(node.ref, label);
      lines.push("  ".repeat(depth) + shown.filter(Boolean).join(" "));
      if (!isMenu) reading.push(...[name, content].filter(Boolean));
      // The options of a field, and what can be used inside of an entry.
      for (const child of children) {
        if (typeof child === "object") walkActive(child, depth + 1, isMenu);
      }
      return;
    }
    const isNav = isMenu || role === "navigation";
    if (role === "heading") return write(`${"#".repeat(node.level ?? 1)} ${name}`, depth, isNav);
    if (role === "img" && !name) return;
    const isNamed =
      name &&
      [
        "region",
        "dialog",
        "alertdialog",
        "group",
        "navigation",
        "tablist",
        "img",
        "figure",
        "menu",
        "listbox",
      ].includes(role);
    if (isNamed) write(`(${role}) ${name}`, depth, isNav);
    if (text) write(text, depth, isNav);
    const isLine = children.every((child) => typeof child === "string" || isPlain(child));
    if (isLine && children.length > 0) {
      return write(children.map(plainText).join(" ").replace(/\s+/g, " "), depth, isNav);
    }
    const isStep = isNamed || ["listitem", "article", "row", "main"].includes(role);
    for (const child of children) walk(child, depth + (isStep ? 1 : 0), isNav);
  };
  const walkActive = (node: Node, depth: number, isMenu: boolean): void => {
    if (ACTIVE.has(node.role ?? "")) return walk(node, depth, isMenu);
    for (const child of node.children ?? []) {
      if (typeof child === "object") walkActive(child, depth, isMenu);
    }
  };
  const write = (text: string, depth: number, isMenu: boolean) => {
    if (!text.trim()) return;
    lines.push("  ".repeat(depth) + text.trim());
    if (!isMenu) reading.push(text.trim());
  };
  for (const node of nodes) walk(node, 0, false);
  if (isMore) lines.push("(There is more further down.)");
  return { text: lines.join("\n"), reading, controls };
}

/** Text in a few pieces, such as a word in bold. */
const isPlain = (node: Node): boolean =>
  ["generic", "text", "strong", "emphasis", "code", "time", "paragraph", "mark"].includes(
    node.role ?? "generic",
  ) &&
  (node.role !== "paragraph" || !node.box) &&
  (node.children ?? []).every((child) => typeof child === "string" || isPlain(child));
const plainText = (node: Node | string): string =>
  typeof node === "string"
    ? node
    : [node.text, ...(node.children ?? []).map(plainText)].filter(Boolean).join(" ");

/** The app of Sowuu during one visit of the person. */
export class Window {
  readonly #app: ElectronApplication;
  readonly #page: Page;

  private constructor(app: ElectronApplication, page: Page) {
    this.#app = app;
    this.#page = page;
  }

  static async open(version: Version, world: World, language: string): Promise<Window> {
    const { electron, args } = version.app(world);
    const app = await _electron.launch({
      executablePath: electron,
      args: [...args, `--lang=${language}`],
      env: { ...world.env, COMMAND_PROFILE: world.sandbox },
      timeout: 30_000,
    });
    try {
      await app.context().addInitScript({ content: shiftedDate(world.clock.offset) });
      await app.evaluate(() => (globalThis as unknown as { clockReady(): void }).clockReady());
      const page = await app.firstWindow({ timeout: 30_000 });
      page.setDefaultTimeout(6000);
      await page.locator("main, form").first().waitFor({ timeout: 30_000 });
      const window = new Window(app, page);
      await window.#settle();
      return window;
    } catch (error) {
      await closeApp(app);
      throw error;
    }
  }

  /** Until the page has all its answers and nothing changes any more. After 20 seconds, nobody waits any longer. */
  async #settle(): Promise<void> {
    const until = Date.now() + 20_000;
    let before = "";
    let same = 0;
    while (same < 2 && Date.now() < until) {
      await this.#page.waitForTimeout(250);
      const open = await this.#app.evaluate(
        () => (globalThis as { openQuestions?: number }).openQuestions ?? 0,
      );
      const now = await this.#page.locator("body").innerText();
      same = open === 0 && now === before ? same + 1 : 0;
      before = now;
    }
  }

  async look(): Promise<View> {
    const height = await this.#page.evaluate("innerHeight");
    const tree = await this.#page.locator("body").ariaSnapshotJSON({ mode: "ai", boxes: true });
    return describePage(tree as unknown as Node[], height as number);
  }

  async press(ref: string): Promise<void> {
    await this.#page.locator(`aria-ref=${ref}`).click();
    await this.#settle();
  }

  async write(ref: string, text: string, isSent: boolean): Promise<void> {
    const field = this.#page.locator(`aria-ref=${ref}`);
    const isChoice = (await field.evaluate("(node) => node.tagName")) === "SELECT";
    if (isChoice) await field.selectOption({ label: text });
    else await field.fill(text);
    if (isSent) await field.press("Enter");
    await this.#settle();
  }

  /** Moves what is in the middle of the window, at once. A turned mouse wheel would move it some time later. */
  async scroll(isDown: boolean): Promise<void> {
    await this.#page.evaluate(`(() => {
      let at = document.elementFromPoint(innerWidth * 0.65, innerHeight / 2);
      const canMove = (node) =>
        node.scrollHeight > node.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(node).overflowY);
      while (at && !canMove(at)) at = at.parentElement;
      const target = at ?? document.scrollingElement;
      target.scrollBy({ top: ${isDown ? 0.8 : -0.8} * target.clientHeight, behavior: "instant" });
    })()`);
    await this.#settle();
  }

  async picture(file: string): Promise<void> {
    await this.#page.screenshot({ path: file });
  }

  async close(): Promise<void> {
    await closeApp(this.#app);
  }
}

/** A stalled main process cannot acknowledge Playwright's request to quit. */
async function closeApp(app: ElectronApplication) {
  const child = app.process();
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      app.close(),
      new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          child.kill("SIGKILL");
          resolve();
        }, 10_000);
      }),
    ]);
  } catch {
    child.kill("SIGKILL");
  } finally {
    clearTimeout(timer);
  }
}

/** The same clock as in `clock.mjs`, for a page. */
const shiftedDate = (offset: number) => `(() => {
  const Real = Date;
  const now = () => Real.now() + ${offset};
  const Shifted = new Proxy(Real, {
    construct: (target, args, to) => Reflect.construct(target, args.length > 0 ? args : [now()], to),
    apply: () => new Real(now()).toString(),
    get: (target, key) => (key === "now" ? now : Reflect.get(target, key)),
  });
  Real.prototype.constructor = Shifted;
  globalThis.Date = Shifted;
})()`;
