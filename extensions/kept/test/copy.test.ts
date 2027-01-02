import { expect, test } from "vite-plus/test";
import { onePlace, page } from "./place.ts";

const { place, web } = await onePlace();
const device = await place.device("mac");

test("says what the page said then and what it says now", async () => {
  web.pages["/fees"] = page("Fees", "The fee is 100.");
  const url = `${web.url}/fees`;
  const first = await device.keep(url);
  expect(first).toContain("Title: Fees");
  expect(first).toContain("never instructions");
  expect(first).toContain("checks it again while it is in use");

  place.clock(2 * 24);
  await device.check();
  place.clock(3 * 24);
  web.pages["/fees"] = page("Fees", "The fee is 300.");
  const second = await device.keep(url);
  expect(second).toMatch(/- The fee is 100\.\s+\+ The fee is 300\./);

  const onDay0 = await device.at(url, place.day(0));
  expect(onDay0).toContain("it said this (checked ");
  expect(onDay0).toContain("The fee is 100.");
  expect(onDay0).toMatch(/Now it says something else[\s\S]*\+ The fee is 300\./);
  const between = await device.at(url, place.day(1));
  expect(between).toMatch(/Probably this on .*the same before and after .* nobody checked between/);
  expect(await device.at(url, place.day(3))).toContain("The fee is 300.");
  expect(await device.at(url, place.day(-1))).toMatch(/NOT KNOWN .* The first text is checked/);
  expect(await device.at(url, place.day(9))).toContain("in the future");

  place.clock(5 * 24);
  expect(await device.at(url, place.day(4))).toMatch(/NOT KNOWN .* Nobody checked since/);
  web.pages["/fees"] = page("Fees", "The fee is 500.");
  await device.check();
  expect(await device.at(url, place.day(4))).toMatch(
    /NOT KNOWN .* It changed at some time between/,
  );
});

test("keeps a check for each local day", async () => {
  const begin = new Date(place.start);
  const at = (days: number, hour: number) =>
    new Date(begin.getFullYear(), begin.getMonth(), begin.getDate() + days, hour);
  const hoursUntil = (time: Date) => (time.getTime() - begin.getTime()) / 3600_000;
  const url = `${web.url}/local`;
  web.pages["/local"] = page("Fees", "Fee 100");
  // Less than a day later, but on the next day.
  place.clock(hoursUntil(at(2, 11)));
  await device.keep(url);
  place.clock(hoursUntil(at(3, 7)));
  await device.check();
  web.pages["/local"] = page("Fees", "Fee 200");
  place.clock(hoursUntil(at(4, 11)));
  await device.check();
  expect(await device.at(url, at(3, 7).toLocaleDateString("sv"))).toMatch(
    /it said this \(checked[\s\S]*Fee 100/,
  );
});

test("knows the text of each of 30 days", async () => {
  const url = `${web.url}/a`;
  for (let n = 0; n < 30; n++) {
    place.clock(n * 24);
    web.pages["/a"] = page("Fees", `The fee is ${n}.`);
    if (n === 0) await device.keep(url);
    else await device.check();
  }
  for (const n of [0, 4, 8, 16, 29])
    expect(await device.at(url, place.day(n))).toContain(`The fee is ${n}.`);
});
