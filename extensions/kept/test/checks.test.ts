import * as fs from "node:fs";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { eventually, onePlace, page } from "./place.ts";

const { place, web } = await onePlace();
const device = await place.device("mac");

/** A page that counts how often somebody asked for it. */
function counted(path: string, text: string) {
  let asked = 0;
  web.pages[path] = (_, response) => {
    asked++;
    response.writeHead(200, { "content-type": "text/html" }).end(page("A", text));
  };
  return () => asked;
}

test("checks slow down, stop, and begin again when somebody names the page", async () => {
  const asked = counted("/a", "x");
  const url = `${web.url}/a`;
  const askedAt = async (hours: number) => {
    const before = asked();
    place.clock(hours);
    await device.check();
    return asked() - before;
  };
  await device.keep(url);
  expect(await askedAt(3)).toBe(0);
  expect(await askedAt(5)).toBe(1);
  expect(await askedAt(20 * 24)).toBe(1);
  expect(await askedAt(20 * 24 + 5)).toBe(0);
  expect(await askedAt(31 * 24)).toBe(0);
  expect((await device.copy(url)).meta.details).toMatchObject({ quiet: true });

  fs.mkdirSync(join(device.root, "personal/care/visit"), { recursive: true });
  fs.writeFileSync(join(device.root, "personal/care/visit/index.md"), `# Visit\n\nSee ${url}.\n`);
  await eventually(async () => expect(await askedAt(31 * 24 + 1)).toBe(1));
  expect((await device.copy(url)).meta.details).not.toHaveProperty("quiet");

  await device.press(url, "stopChecking");
  expect(await askedAt(32 * 24)).toBe(0);
  await device.press(url, "resumeChecking");
  expect(await askedAt(33 * 24)).toBe(1);
});

test("checks leave alone what the person deleted", async () => {
  web.pages["/a"] = page("A", "text");
  const url = `${web.url}/a`;
  await device.keep(url);
  place.clock(5);
  await device.check();
  const { uri } = await device.copy(url);
  await device.client.remove({ uri, actor: "tester" });
  const asked = counted("/a", "new text");
  const found = () =>
    device.database((db) =>
      db.prepare("SELECT path FROM found WHERE id = (SELECT id FROM pages WHERE url = ?)").all(url),
    );
  expect(found()).not.toEqual([]);
  place.clock(10);
  await device.check();
  expect(asked()).toBe(0);
  // What they deleted does not stay in the database of this device either.
  expect(found()).toEqual([]);
  expect(await device.keep(url)).toMatch(
    /FAILED[\s\S]*The person deleted this copy[\s\S]*undelete/,
  );
  expect(asked()).toBe(0);
  const text = place.file("x.md", "# A\n\npaper");
  expect(await device.keep(url, "--from", text)).toMatch(/FAILED[\s\S]*nothing was saved/);
  expect(found()).toEqual([]);

  // If the person brings it back, its checks go on without anybody naming it again.
  await device.client.undelete({ uris: [uri], actor: "tester" });
  place.clock(20);
  await device.check();
  expect((await device.copy(url)).text).toContain("new text");
});

// The last one here, because its page is checked in every test that follows.
test("checks go on without an end when the person wants that", async () => {
  const asked = counted("/a", "x");
  const url = `${web.url}/a`;
  expect(await device.keep(url, "--watch")).toContain("every 4 hours");
  place.clock(90 * 24);
  await device.check();
  // Another look at the page does not end it.
  await device.keep(url);
  place.clock(180 * 24);
  await device.check();
  place.clock(180 * 24 + 5);
  await device.check();
  expect(asked()).toBe(5);
  expect((await device.copy(url)).meta.details).not.toHaveProperty("quiet");
});
