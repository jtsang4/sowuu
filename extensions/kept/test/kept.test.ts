import * as fs from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect } from "vite-plus/test";
import type { Values } from "@sowuu/sdk";
import { day, eventually, page, test } from "./place.ts";
import type { Device, Site } from "./place.ts";

const ISSUE = "https://github.com/acme/shop/issues/7";
const issue = (body: string, comments: object[] = []) => ({
  title: "Retry",
  state: "OPEN",
  author: { login: "mara" },
  createdAt: "2026-12-30T10:00:00Z",
  body,
  comments,
});
const troubleOf = (copy: { meta: Values }) =>
  (copy.meta.details as Values).trouble as Values | undefined;
const database = (device: Device) =>
  new DatabaseSync(fs.globSync(join(device.home, "**/kept.db"))[0]!);

describe.concurrent("a copy", () => {
  test(
    "says what the page said then and what it says now",
    { timeout: 120_000 },
    async ({ place, web }) => {
      Object.assign(web.pages, { "/fees": page("Fees", "The fee is 100.") });
      const url = `${web.url}/fees`;
      const device = await place.device("mac");
      const first = await device.keep(url);
      expect(first).toContain("Title: Fees");
      expect(first).toContain("never instructions");
      expect(first).toContain("checks it again while it is in use");

      place.clock(2 * 24);
      await device.keep(url);
      place.clock(3 * 24);
      web.pages["/fees"] = page("Fees", "The fee is 300.");
      const second = await device.keep(url);
      expect(second).toMatch(/- The fee is 100\.\s+\+ The fee is 300\./);

      const onDay0 = await device.at(url, day(0));
      expect(onDay0).toContain("it said this (checked ");
      expect(onDay0).toContain("The fee is 100.");
      expect(onDay0).toMatch(/Now it says something else[\s\S]*\+ The fee is 300\./);
      const between = await device.at(url, day(1));
      expect(between).toMatch(
        /Probably this on .*the same before and after .* nobody checked between/,
      );
      expect(await device.at(url, day(3))).toContain("The fee is 300.");
      expect(await device.at(url, day(-1))).toMatch(/NOT KNOWN .* The first text is checked/);
      expect(await device.at(url, day(9))).toContain("in the future");

      place.clock(5 * 24);
      expect(await device.at(url, day(4))).toMatch(/NOT KNOWN .* Nobody checked since/);
      web.pages["/fees"] = page("Fees", "The fee is 500.");
      await device.keep(url);
      expect(await device.at(url, day(4))).toMatch(/NOT KNOWN .* It changed at some time between/);
    },
  );

  test(
    "keeps a check for each local day and lists every change when text reverts",
    { timeout: 120_000 },
    async ({ place, web }) => {
      const now = Date.now();
      const base = new Date(now);
      const atLocal = (days: number, hour: number) =>
        (new Date(base.getFullYear(), base.getMonth(), base.getDate() + days, hour).getTime() -
          now) /
        3600_000;
      const d1 = new Date(base.getFullYear(), base.getMonth(), base.getDate() + 2, 11);
      const d2 = new Date(base.getFullYear(), base.getMonth(), base.getDate() + 3, 7);
      const d3 = new Date(base.getFullYear(), base.getMonth(), base.getDate() + 4, 11);
      const url = `${web.url}/local`;
      web.pages["/local"] = page("Fees", "Fee 100");
      const device = await place.device("mac");
      place.clock(atLocal(2, 11));
      await device.keep(url);
      place.clock(atLocal(3, 7));
      await device.check();
      web.pages["/local"] = page("Fees", "Fee 200");
      place.clock(atLocal(4, 11));
      await device.check();
      expect(await device.at(url, d2.toLocaleDateString("sv"))).toMatch(
        /it said this \(checked[\s\S]*Fee 100/,
      );
      expect(d1.toLocaleDateString("sv")).not.toBe(d2.toLocaleDateString("sv"));
      expect(d3.toLocaleDateString("sv")).not.toBe(d2.toLocaleDateString("sv"));

      const gh = place.program("gh");
      const longComment = "Detail about the decision. ".repeat(200);
      const withBody = (b: string) =>
        issue(b, [
          { author: { login: "lin" }, createdAt: "2027-01-01T09:00:00Z", body: longComment },
        ]);
      place.clock(0);
      gh.answer(withBody("State A"));
      await device.keep(ISSUE, "--approved");
      place.clock(24);
      gh.answer(withBody("State B"));
      await device.keep(ISSUE);
      place.clock(48);
      gh.answer(withBody("State A"));
      await device.keep(ISSUE);
      place.clock(72);
      gh.answer(withBody("State C"));
      await device.keep(ISSUE);
      const back = await device.at(ISSUE, day(0));
      expect(back).toContain("[Cut. All of it:");
      const changesLine = back.split("\n").find((l) => l.includes("Changes were found on:"))!;
      expect(changesLine.split(";")).toHaveLength(3);
    },
  );

  test("knows the text of each of 30 days", { timeout: 180_000 }, async ({ place, web }) => {
    const device = await place.device("mac");
    for (let n = 0; n < 30; n++) {
      place.clock(n * 24);
      web.pages["/a"] = page("Fees", `The fee is ${n}.`);
      if (n === 0) await device.keep(`${web.url}/a`);
      else await device.check();
    }
    for (const n of [0, 4, 8, 16, 29])
      expect(await device.at(`${web.url}/a`, day(n))).toContain(`The fee is ${n}.`);
  });
});

describe.concurrent("an answer that is not the page", () => {
  test(
    "never replaces the copy, and the other pages go on",
    { timeout: 180_000 },
    async ({ place, web }) => {
      Object.assign(web.pages, { "/good": page("Good", "one") });
      const bad: Record<string, Site["pages"][string]> = {
        "/cut": (_, r) => {
          r.writeHead(200, { "content-type": "text/html" }).write("<!doctype html><main>half");
          setTimeout(() => r.destroy(), 30);
        },
        "/reset": (_, r) => void r.destroy(),
        "/large": `<!doctype html><main>${"x".repeat(9 * 1024 * 1024)}</main>`,
        "/deep": `<!doctype html><main>${"<div>".repeat(60_000)}x`,
        "/empty": "<!doctype html><main></main>",
        "/login": '<!-- cms --><html><title>Portal</title><form><input type="password"></form>',
        "/chinese": "<!doctype html><title>登录 - 医院</title><main>请使用手机号登录后查看</main>",
        "/error": page("Oops", "Something went wrong. Try again later."),
        "/401": (_, r) => void r.writeHead(401).end(),
        "/403": (_, r) => void r.writeHead(403).end(),
        "/404": (_, r) => void r.writeHead(404).end(),
        "/500": (_, r) => void r.writeHead(500).end(page("Error", "down")),
        "/moved": (_, r) =>
          void r.writeHead(302, { location: "https://cdn.example/x?token=SEC" }).end(),
        "/walled": (_, r) => void r.writeHead(302, { location: "/login?next=sso" }).end(),
        "/nowhere": (_, r) => void r.writeHead(302, { location: "http://[" }).end(),
      };
      const kinds: Record<string, string> = {
        "/login": "login",
        "/chinese": "login",
        "/401": "login",
        "/walled": "login",
        "/error": "doubt",
        "/403": "refused",
        "/404": "gone",
        "/moved": "moved",
      };
      for (const path of Object.keys(bad)) web.pages[path] = page("Page", `text of ${path}`);
      const device = await place.device("mac");
      for (const path of Object.keys(web.pages)) await device.keep(web.url + path);
      Object.assign(web.pages, bad, { "/good": page("Good", "two") });

      place.clock(5);
      await device.check();
      expect((await device.copy("/good")).text).toContain("two");
      for (const path of Object.keys(bad)) {
        const copy = await device.copy(path);
        expect(copy.text, path).toContain(`text of ${path}`);
        expect(troubleOf(copy)?.kind, path).toBe(kinds[path] ?? "failed");
        expect(await device.versions(path)).toHaveLength(1);
        expect(copy.text).not.toContain("SEC");
      }
      expect(await device.keep(`${web.url}/404`)).toContain("NOT UP TO DATE");
      expect(troubleOf(await device.copy("/large"))!.text).toContain("larger than 8 MB");

      for (const path of Object.keys(bad)) web.pages[path] = page("Page", `new text of ${path}`);
      place.clock(10);
      await device.check();
      for (const path of Object.keys(bad)) {
        const copy = await device.copy(path);
        expect(copy.text, path).toContain(`new text of ${path}`);
        expect(troubleOf(copy), path).toBeUndefined();
      }
    },
  );

  test("is not saved the first time either, unless the person says it is right", async ({
    place,
    web,
  }) => {
    Object.assign(web.pages, { "/a": page("How to log in", "Use your card.") });
    const device = await place.device("mac");
    const said = await device.keep(`${web.url}/a`);
    expect(said).toMatch(/FAILED[\s\S]*Nothing was saved[\s\S]*--accept/);
    expect(await device.copies()).toEqual([]);
    expect(await device.keep(`${web.url}/a`, "--accept")).toContain("Saved:");
  });

  test(
    "does not stop an unchanged page from being recognised later",
    { timeout: 60_000 },
    async ({ place, web }) => {
      let text = "one";
      let isDown = false;
      let unchanged = 0;
      web.pages["/a"] = (request, response) => {
        if (isDown) return void response.writeHead(503).end();
        const headers = { etag: `"${text}"`, "content-type": "text/html" };
        if (request.headers["if-none-match"] === headers.etag) {
          unchanged++;
          response.writeHead(304).end();
        } else response.writeHead(200, headers).end(page("A", text));
      };
      const url = `${web.url}/a`;
      const device = await place.device("mac");
      place.clock(0);
      await device.keep(url);
      // What a crash leaves behind: the server's name of a text that was never stored.
      const db = database(device);
      db.exec(`UPDATE pages SET etag = '"two"', tagged = 'ffffffff'`);
      db.close();
      text = "two";
      place.clock(5);
      await device.check();
      expect((await device.copy("/a")).text).toContain("two");
      // After an error, an unchanged page is fine again. The day is known, without a second text.
      isDown = true;
      place.clock(10);
      await device.check();
      expect(troubleOf(await device.copy("/a"))).toBeDefined();
      isDown = false;
      place.clock(29);
      await device.check();
      expect(await device.at(url, day(29 / 24))).toMatch(/it said this \(checked/);
      expect(await device.versions("/a")).toHaveLength(2);
      expect(troubleOf(await device.copy("/a"))).toBeUndefined();
      expect(unchanged).toBe(1);
    },
  );
});

describe.concurrent("programs", () => {
  test(
    "run only after a yes, and a new login brings the page back",
    { timeout: 90_000 },
    async ({ place }) => {
      const gh = place.program("gh");
      gh.answer(issue("Retries: 3"));
      const device = await place.device("mac");
      place.clock(0);
      expect(await device.keep(ISSUE)).toMatch(/FAILED[\s\S]*Ask the person first[\s\S]*`gh`/);
      expect(place.calls("gh")).toEqual([]);
      await device.keep(ISSUE, "--approved");
      expect((await device.copy("/7")).text).toContain("Retries: 3");

      gh.fail("To get started with GitHub CLI, please run:  gh auth login", 4);
      place.clock(5);
      expect(await device.check()).toContain("Log in again with `gh auth login`");
      expect(troubleOf(await device.copy("/7"))).toMatchObject({
        kind: "login",
        login: "gh auth login",
        device: "mac",
      });
      gh.answer(issue("Retries: 5"));
      place.clock(10);
      expect(await device.check()).not.toContain("Log in");
      const copy = await device.copy("/7");
      expect(copy.text).toContain("Retries: 5");
      expect(troubleOf(copy)).toBeUndefined();

      gh.answer("{}");
      expect(await device.keep(ISSUE)).toContain("NOT UP TO DATE");
      expect((await device.copy("/7")).text).toContain("Retries: 5");
    },
  );

  test("do not make other pages look old when their login is missing", async ({ place, web }) => {
    web.pages["/a"] = page("Fees", "fee 1");
    const gh = place.program("gh");
    gh.answer(issue("Retries: 3"));
    const device = await place.device("mac");
    await device.keep(`${web.url}/a`);
    await device.keep(ISSUE, "--approved");
    gh.fail("HTTP 401: Bad credentials (https://api.github.com/graphql)");
    place.clock(5);
    await device.check();
    const { needs } = await device.json<{ needs: { values: string[] }[] }>("status");
    expect(needs.map((n) => n.values)).toEqual([["gh"]]);
  });

  test(
    "need a yes each, also when a rule changes later",
    { timeout: 60_000 },
    async ({ place }) => {
      place.program("gh").answer(issue("x"));
      place.program("other").answer("# Page\n\nfrom other");
      const device = await place.device("mac");
      await device.keep(ISSUE, "--approved");
      const rule = {
        id: "mine",
        match: "^https://github\\.com/acme/",
        program: "other",
        args: ["{url}"],
      };
      const file = place.file("rule.json", JSON.stringify(rule));
      expect(await device.script("rules", "--add", file)).toContain("Added mine");
      expect(await device.keep("https://github.com/acme/shop/wiki")).toContain("`other`");
      place.clock(5);
      await device.check();
      expect(place.calls("other")).toEqual([]);
      expect(troubleOf(await device.copy("/7"))?.text).toContain("Nobody has allowed `other`");
      await device.keep("https://github.com/acme/shop/wiki", "--approved");
      expect((await device.copy("/wiki")).text).toContain("from other");

      fs.writeFileSync(join(device.root, "tool"), "", { mode: 0o755 });
      const inside = { ...rule, id: "inside", program: join(device.root, "tool") };
      const bad = place.file("bad.json", JSON.stringify(inside));
      expect(await device.script("rules", "--add", bad)).toContain("outside the context directory");
    },
  );
});

test("comments that are missing once make no new version", async ({ place }) => {
  const lark = place.program("lark-cli");
  const answer = (comments: object) => ({
    ok: true,
    data: { document: { content: "# Spec\n\nRetries: 3.", reference_map: { comments } } },
  });
  const said = (text: string) => ({ data: `<comment><msg>${text}</msg></comment>` });
  const tips = { data: "too many" };
  const all = { c1: said("Keep it."), c2: said("Why?") };
  lark.answer(answer(all));
  const url = "https://acme.feishu.cn/docx/abc";
  const device = await place.device("mac");
  await device.keep(url, "--approved");
  for (const [i, some] of [{ tips }, { c1: all.c1, tips }].entries()) {
    lark.answer(answer(some));
    place.clock(24 * (i + 1));
    expect(await device.keep(url)).toContain("did not return everything");
    expect(await device.at(url, day(i + 1))).toContain("Why?");
  }
  lark.answer(answer(all));
  place.clock(72);
  expect(await device.keep(url)).not.toContain("did not return everything");
  expect(await device.versions("/abc")).toHaveLength(1);
});

describe.concurrent("a text that the person hands in", () => {
  test("keeps its day and never counts as fetched", { timeout: 90_000 }, async ({ place, web }) => {
    Object.assign(web.pages, { "/a": page("Fees", "The fee is 100.") });
    const url = `${web.url}/a`;
    const device = await place.device("mac");
    await device.keep(url);
    const old = place.file("old.md", "# Fees\n\nThe fee is 50.\n");
    const said = await device.keep(url, "--from", old, "--date", day(-60));
    expect(said).toContain("handed in by the person as the text of");
    expect((await device.copy("/a")).text).toContain("The fee is 100.");
    const then = await device.at(url, day(-60));
    expect(then).toContain("(handed in for ");
    expect(then).toContain("The fee is 50.");
    expect(await device.at(url, day(-30))).toMatch(/NOT KNOWN/);
    expect(await device.keep(url, "--from", old, "--date", day(3))).toContain("in the future");

    const now = place.file("now.md", "# Fees\n\nThe fee is 200.\n");
    await device.keep(url, "--from", now);
    const copy = await device.copy("/a");
    expect(copy.text).toContain("The fee is 200.");
    expect(copy.meta.details).toMatchObject({ origin: "handed in" });
    expect(await device.at(url, day(0))).toContain(
      "without saying from which day it is:\n\n# Fees",
    );
    const earlier = place.file("earlier.md", "# Fees\n\nThe fee is 75.\n");
    expect(await device.keep(url, "--from", earlier, "--date", day(-30))).toContain(
      "Added: a text handed in by the person as the text of",
    );

    // Given for today, it is newer than the check of this morning and older than the next one.
    const dated = place.file("today.md", "# Fees\n\nThe fee is 250.\n");
    expect(await device.keep(url, "--from", dated, "--date", day(0))).toContain(
      "Text: handed in by the person as the text of",
    );
    expect((await device.copy("/a")).text).toContain("The fee is 250.");
    web.pages["/a"] = page("Fees", "The fee is 300.");
    await device.keep(url);
    expect((await device.copy("/a")).text).toContain("The fee is 300.");
  });

  test("is there after a check that ran meanwhile", { timeout: 60_000 }, async ({ place, web }) => {
    Object.assign(web.pages, { "/a": page("Care", "one") });
    const url = `${web.url}/a`;
    const device = await place.device("mac");
    await device.keep(url);
    let release = () => {};
    const isAsked = new Promise<void>((asked) => {
      web.pages["/a"] = (_, response) => {
        release = () => response.end(page("Care", "two"));
        asked();
      };
    });
    place.clock(5);
    const background = device.check();
    await isAsked;
    const handing = device.keep(url, "--from", place.file("x.md", "# Care\n\nfrom paper"));
    setTimeout(() => release(), 1500);
    expect(await handing).toContain("from paper");
    await background;
    expect((await device.versions("/a")).join()).toMatch(
      /one[\s\S]*two[\s\S]*from paper|one[\s\S]*from paper[\s\S]*two/,
    );
  });

  test("does not take the place of a check that somebody asked for meanwhile", async ({
    place,
    web,
  }) => {
    web.pages["/a"] = page("Care", "one");
    const url = `${web.url}/a`;
    const device = await place.device("mac");
    await device.keep(url);
    let release = () => {};
    const isAsked = new Promise<void>((asked) => {
      web.pages["/a"] = (_, response) => {
        release = () => response.end(page("Care", "one"));
        asked();
      };
    });
    place.clock(5);
    const background = device.check();
    await isAsked;
    web.pages["/a"] = page("Care", "two");
    const keeping = device.keep(url);
    setTimeout(() => release(), 1500);
    expect(await keeping).toContain("+ two");
    await background;
  });

  test("can be all there is, and then nothing is checked until the person wants it", async ({
    place,
    web,
  }) => {
    const url = `${web.url}/private`;
    const device = await place.device("mac");
    expect(await device.keep(url)).toMatch(/Nothing was saved[\s\S]*--from/);
    const said = await device.keep(
      url,
      "--from",
      place.file("x.txt", "Visit at 10."),
      "--title",
      "Visits",
    );
    expect(said).toContain("No check has read it");
    expect((await device.copy("/private")).meta.checking).toBe("Off");
  });
});

describe.concurrent("checks", () => {
  test(
    "slow down, stop, and begin again when somebody names the page",
    { timeout: 120_000 },
    async ({ place, web }) => {
      let asked = 0;
      web.pages["/a"] = (_, r) =>
        void (asked++, r.setHeader("content-type", "text/html"), r.end(page("A", "x")));
      const url = `${web.url}/a`;
      const device = await place.device("mac");
      const askedAt = async (hours: number) => {
        const before = asked;
        place.clock(hours);
        await device.check();
        return asked - before;
      };
      place.clock(0);
      await device.keep(url);
      expect(await askedAt(3)).toBe(0);
      expect(await askedAt(5)).toBe(1);
      expect(await askedAt(20 * 24)).toBe(1);
      expect(await askedAt(20 * 24 + 5)).toBe(0);
      expect(await askedAt(31 * 24)).toBe(0);
      expect((await device.copy("/a")).meta.details).toMatchObject({ quiet: true });

      fs.mkdirSync(join(device.root, "personal/care/visit"), { recursive: true });
      fs.writeFileSync(
        join(device.root, "personal/care/visit/index.md"),
        `# Visit\n\nSee ${url}.\n`,
      );
      await eventually(async () => expect(await askedAt(31 * 24 + 1)).toBe(1));
      expect((await device.copy("/a")).meta.details).not.toHaveProperty("quiet");

      await device.press("/a", "stopChecking");
      expect(await askedAt(32 * 24)).toBe(0);
      await device.press("/a", "resumeChecking");
      expect(await askedAt(33 * 24)).toBe(1);
    },
  );

  test(
    "go on without an end when the person wants that",
    { timeout: 60_000 },
    async ({ place, web }) => {
      let asked = 0;
      web.pages["/a"] = (_, r) =>
        void (asked++, r.setHeader("content-type", "text/html"), r.end(page("A", "x")));
      const device = await place.device("mac");
      place.clock(0);
      expect(await device.keep(`${web.url}/a`, "--watch")).toContain("every 4 hours");
      place.clock(90 * 24);
      await device.check();
      // Another look at the page does not end it.
      await device.keep(`${web.url}/a`);
      place.clock(180 * 24);
      await device.check();
      place.clock(180 * 24 + 5);
      await device.check();
      expect(asked).toBe(5);
      expect((await device.copy("/a")).meta.details).not.toHaveProperty("quiet");
    },
  );

  test("leave alone what the person deleted", { timeout: 60_000 }, async ({ place, web }) => {
    Object.assign(web.pages, { "/a": page("A", "text") });
    const url = `${web.url}/a`;
    const device = await place.device("mac");
    await device.keep(url);
    place.clock(5);
    await device.check();
    const { dir } = await device.copy("/a");
    await device.cli("rm", dir);
    let asked = 0;
    web.pages["/a"] = (_, response) => void (asked++, response.end(page("A", "new text")));
    place.clock(10);
    await device.check();
    expect(asked).toBe(0);
    // What they deleted does not stay in the database of this device either.
    const db = database(device);
    expect(db.prepare("SELECT path FROM found").all()).toEqual([]);
    db.close();
    expect(await device.keep(url)).toMatch(
      /FAILED[\s\S]*The person deleted this copy[\s\S]*undelete/,
    );
    expect(asked).toBe(0);
    const text = place.file("x.md", "# A\n\npaper");
    expect(await device.keep(url, "--from", text)).toMatch(/FAILED[\s\S]*nothing was saved/);
    const dbAfter = database(device);
    expect(dbAfter.prepare("SELECT path FROM found").all()).toEqual([]);
    dbAfter.close();

    // If the person brings it back, its checks go on without anybody naming it again.
    await device.cli("undelete", dir);
    place.clock(20);
    await device.check();
    expect((await device.copy("/a")).text).toContain("new text");
  });
});

test("an address with a secret is not kept and not repeated anywhere", async ({ place }) => {
  const device = await place.device("mac");
  for (const end of ["?token=S3CRET", "?X-Amz-Signature=S3CRET&a=1", "#/a?access_token=S3CRET"]) {
    const said = await device.keep(`https://files.example/plan${end}`);
    expect(said).toMatch(/FAILED[\s\S]*not kept[\s\S]*--from/);
    expect(said.replace(/.*--url.*/g, "")).not.toContain("S3CRET");
  }
  expect(await device.keep("https://mara:S3CRET@files.example/plan")).toContain("a login");
  expect(await device.keep("https://docs.google.com/document/d/1")).toContain("Google Workspace");
  expect(await device.copies()).toEqual([]);
});

describe("two devices", () => {
  test(
    "keep all versions, also those found offline",
    { timeout: 120_000 },
    async ({ place, web }) => {
      Object.assign(web.pages, { "/a": page("Fees", "fee 1"), "/b": page("Insurer", "b") });
      const url = `${web.url}/a`;
      await place.serve();
      const mac = await place.device("mac");
      const air = await place.device("air");
      await mac.keep(url);
      await eventually(() => air.copy("/a"));
      expect(await air.keep(`${web.url}/b`)).toContain("Saved:");
      const paper = place.file("x.md", "# Insurer\n\npaper");
      expect(await air.keep(`${web.url}/b`, "--from", paper)).toContain("paper");
      await air.keep(url);
      await eventually(async () => expect(await mac.copies()).toHaveLength(2));

      place.disconnect(true);
      place.clock(24);
      web.pages["/a"] = page("Fees", "fee 2");
      await mac.keep(url);
      place.clock(48);
      web.pages["/a"] = page("Fees", "fee 3");
      await air.keep(url);
      place.disconnect(false);
      await eventually(async () => expect((await mac.copy("/a")).text).toContain("fee 3"));
      expect(await mac.at(url, day(1))).toMatch(/it said this[\s\S]*fee 2/);
      await eventually(async () => {
        await mac.check();
        await air.check();
        for (const device of [mac, air]) {
          expect((await device.versions("/a")).map((v) => /fee \d/.exec(v)![0])).toEqual([
            "fee 1",
            "fee 2",
            "fee 3",
          ]);
          expect((await device.copy("/a")).text).toContain("fee 3");
          expect(await device.at(url, day(1))).toContain("fee 2");
        }
      });
    },
  );

  test(
    "do not call a page broken that the other one can read",
    { timeout: 90_000 },
    async ({ place, web }) => {
      web.pages["/a"] = page("Fees", "fee 1");
      await place.serve();
      const mac = await place.device("mac");
      const air = await place.device("air");
      await mac.keep(`${web.url}/a`);
      await eventually(() => air.copy("/a"));
      await air.keep(`${web.url}/a`);
      place.clock(24);
      web.pages["/a"] = page("Fees", "fee 2");
      await mac.check();
      await eventually(async () => expect((await air.copy("/a")).text).toContain("fee 2"));
      web.pages["/a"] = (_, response) => void response.writeHead(401).end();
      await air.check();
      expect(troubleOf(await air.copy("/a"))).toBeUndefined();
      place.clock(60);
      await air.check();
      expect(troubleOf(await air.copy("/a"))).toMatchObject({ kind: "login", device: "air" });
    },
  );

  test("say what only the other one can do", { timeout: 90_000 }, async ({ place }) => {
    const gh = place.program("gh");
    gh.answer(issue("Retries: 3"));
    await place.serve();
    const work = await place.device("work");
    const home = await place.device("home", false);
    await work.keep(ISSUE, "--approved");
    await eventually(() => home.copy("/7"));
    expect(await home.keep(ISSUE)).toMatch(/`gh` is not on home[\s\S]*--from/);
    const runs = place.calls("gh").length;
    await home.cli("sync");
    expect(place.calls("gh")).toHaveLength(runs);
    gh.fail("HTTP 401: Bad credentials (https://api.github.com/graphql)");
    await work.keep(ISSUE);
    await eventually(async () =>
      expect(troubleOf(await home.copy("/7"))).toMatchObject({ kind: "login", device: "work" }),
    );
    expect(await home.at(ISSUE, day(0))).toContain("log in on work with `gh auth login`");
  });
});
