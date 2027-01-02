import { expect, test } from "vite-plus/test";
import { eventually, onePlace, page } from "./place.ts";

const { place, web } = await onePlace();
const device = await place.device("mac");

/** A page that answers only when the test says so. */
function slowPage(path: string, text: string) {
  let release = () => {};
  const isAsked = new Promise<void>((asked) => {
    web.pages[path] = (_, response) => {
      release = () => response.end(page("Care", text));
      asked();
    };
  });
  return { isAsked, release: () => release() };
}

test("a text that the person hands in keeps its day and never counts as fetched", async () => {
  web.pages["/a"] = page("Fees", "The fee is 100.");
  const url = `${web.url}/a`;
  await device.keep(url);
  const old = place.file("old.md", "# Fees\n\nThe fee is 50.\n");
  const said = await device.keep(url, "--from", old, "--date", place.day(-60));
  expect(said).toContain("handed in by the person as the text of");
  expect((await device.copy(url)).text).toContain("The fee is 100.");
  const then = await device.at(url, place.day(-60));
  expect(then).toContain("(handed in for ");
  expect(then).toContain("The fee is 50.");
  expect(await device.at(url, place.day(-30))).toMatch(/NOT KNOWN/);
  expect(await device.keep(url, "--from", old, "--date", place.day(3))).toContain("in the future");

  const now = place.file("now.md", "# Fees\n\nThe fee is 200.\n");
  await device.keep(url, "--from", now);
  const copy = await device.copy(url);
  expect(copy.text).toContain("The fee is 200.");
  expect(copy.meta.details).toMatchObject({ origin: "handed in" });
  expect(await device.at(url, place.day(0))).toContain(
    "without saying from which day it is:\n\n# Fees",
  );
  const earlier = place.file("earlier.md", "# Fees\n\nThe fee is 75.\n");
  expect(await device.keep(url, "--from", earlier, "--date", place.day(-30))).toContain(
    "Added: a text handed in by the person as the text of",
  );

  // Given for today, it is newer than the check of this morning and older than the next one.
  const dated = place.file("today.md", "# Fees\n\nThe fee is 250.\n");
  expect(await device.keep(url, "--from", dated, "--date", place.day(0))).toContain(
    "Text: handed in by the person as the text of",
  );
  expect((await device.copy(url)).text).toContain("The fee is 250.");
  web.pages["/a"] = page("Fees", "The fee is 300.");
  await device.keep(url);
  expect((await device.copy(url)).text).toContain("The fee is 300.");
});

test("a text that the person hands in is there after a check that ran meanwhile", async () => {
  web.pages["/a"] = page("Care", "one");
  const url = `${web.url}/a`;
  await device.keep(url);
  const { isAsked, release } = slowPage("/a", "two");
  place.clock(5);
  const background = device.check();
  await isAsked;
  const handing = device.keep(url, "--from", place.file("x.md", "# Care\n\nfrom paper"));
  await eventually(() =>
    device.database((db) =>
      expect(db.prepare("SELECT 1 FROM found WHERE text LIKE '%from paper%'").get()).toBeDefined(),
    ),
  );
  release();
  expect(await handing).toContain("from paper");
  await background;
  expect((await device.versions(url)).join()).toMatch(
    /one[\s\S]*two[\s\S]*from paper|one[\s\S]*from paper[\s\S]*two/,
  );
});

test("a check that somebody asks for happens also while another one runs", async () => {
  web.pages["/a"] = page("Care", "one");
  const url = `${web.url}/a`;
  await device.keep(url);
  const { isAsked, release } = slowPage("/a", "one");
  place.clock(5);
  const background = device.check();
  await isAsked;
  web.pages["/a"] = page("Care", "two");
  const keeping = device.keep(url);
  await eventually(() =>
    device.database((db) =>
      expect(db.prepare("SELECT due FROM pages WHERE url = ?").get(url)!.due).not.toBeNull(),
    ),
  );
  release();
  expect(await keeping).toContain("+ two");
  await background;
});

test("a text that the person hands in can be all there is, and then nothing is checked until they want it", async () => {
  const url = `${web.url}/private`;
  expect(await device.keep(url)).toMatch(/Nothing was saved[\s\S]*--from/);
  const text = place.file("x.txt", "Visit at 10.");
  expect(await device.keep(url, "--from", text, "--title", "Visits")).toContain(
    "No check has read it",
  );
  expect((await device.copy(url)).meta.checking).toBe("Off");
  // Retrying an unreadable handed-in page does not turn automatic checking on (or offer "Stop checking").
  expect(await device.keep(url)).toContain("NOT UP TO DATE");
  expect((await device.copy(url)).meta.checking).toBe("Off");
});
