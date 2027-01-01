import { expect, test } from "vite-plus/test";
import { eventually, onePlace, page, troubleOf } from "./place.ts";

const { place, web } = await onePlace();
await place.serve();
const mac = await place.device("mac");
const air = await place.device("air", false);

test("two devices keep all versions, also those found offline", async () => {
  web.pages["/a"] = page("Fees", "fee 1");
  web.pages["/b"] = page("Insurer", "b");
  const url = `${web.url}/a`;
  await mac.keep(url);
  await eventually(() => air.copy(url));
  expect(await air.keep(`${web.url}/b`)).toContain("Saved:");
  const paper = place.file("x.md", "# Insurer\n\npaper");
  expect(await air.keep(`${web.url}/b`, "--from", paper)).toContain("paper");
  await air.keep(url);
  await eventually(async () => expect(await mac.copies()).toHaveLength(2));

  place.disconnect(true);
  place.clock(24);
  web.pages["/a"] = page("Fees", "fee 2");
  await mac.check();
  place.clock(48);
  web.pages["/a"] = page("Fees", "fee 3");
  await air.check();
  expect((await mac.copy(url)).text).toContain("fee 2");
  expect((await air.copy(url)).text).toContain("fee 3");
  place.disconnect(false);
  for (const device of [mac, air]) await device.client.sync();
  await eventually(async () => expect((await mac.copy(url)).text).toContain("fee 3"));
  expect(await mac.at(url, place.day(1))).toMatch(/it said this[\s\S]*fee 2/);
  await eventually(async () => {
    for (const device of [mac, air]) await device.check();
    for (const device of [mac, air]) {
      expect((await device.versions(url)).map((v) => /fee \d/.exec(v)![0])).toEqual([
        "fee 1",
        "fee 2",
        "fee 3",
      ]);
      expect((await device.copy(url)).text).toContain("fee 3");
    }
  });
  expect(await air.at(url, place.day(1))).toContain("fee 2");
});

test("a device does not call a page broken that the other one can read", async () => {
  const url = `${web.url}/a`;
  web.pages["/a"] = page("Fees", "fee 1");
  await mac.keep(url);
  await eventually(() => air.copy(url));
  await air.keep(url);
  place.clock(24);
  web.pages["/a"] = page("Fees", "fee 2");
  await mac.check();
  await eventually(async () => expect((await air.copy(url)).text).toContain("fee 2"));
  web.pages["/a"] = (_, response) => void response.writeHead(401).end();
  await air.check();
  expect(troubleOf(await air.copy(url))).toBeUndefined();
  place.clock(60);
  await air.check();
  expect(troubleOf(await air.copy(url))).toMatchObject({ kind: "login", device: "air" });
});

test("a device says what only the other one can do", async () => {
  const url = "https://github.com/acme/shop/issues/7";
  const gh = place.program("gh");
  gh.answer({
    title: "Retry",
    state: "OPEN",
    author: { login: "mara" },
    createdAt: "2026-12-30T10:00:00Z",
    body: "Retries: 3",
    comments: [],
  });
  await mac.keep(url, "--approved");
  await eventually(() => air.copy(url));
  expect(await air.keep(url)).toMatch(/`gh` is not on air[\s\S]*--from/);
  const runs = place.calls("gh").length;
  await air.client.sync();
  expect(place.calls("gh")).toHaveLength(runs);
  gh.fail("HTTP 401: Bad credentials (https://api.github.com/graphql)");
  await mac.keep(url);
  await eventually(async () =>
    expect(troubleOf(await air.copy(url))).toMatchObject({ kind: "login", device: "mac" }),
  );
  expect(await air.at(url, place.day(0))).toContain("log in on mac with `gh auth login`");
});
