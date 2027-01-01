import { expect, test } from "vite-plus/test";
import { onePlace, page, troubleOf } from "./place.ts";

const { place, web } = await onePlace();
const device = await place.device("mac");

test("an address with a secret is not kept and not repeated anywhere", async () => {
  const said = await device.keep("https://files.example/plan?token=S3CRET");
  expect(said).toMatch(/FAILED[\s\S]*not kept[\s\S]*--from/);
  expect(said.replace(/.*--url.*/g, "")).not.toContain("S3CRET");
  expect(await device.copies()).toEqual([]);
});

test("what is not the page is not saved the first time, unless the person says it is right", async () => {
  web.pages["/a"] = page("How to log in", "Use your card.");
  const said = await device.keep(`${web.url}/a`);
  expect(said).toMatch(/FAILED[\s\S]*Nothing was saved[\s\S]*--accept/);
  expect(await device.copies()).toEqual([]);
  expect(await device.keep(`${web.url}/a`, "--accept")).toContain("Saved:");
});

// `read.test.ts` has every kind of such an answer.
test("what is not the page never replaces the copy, and the other pages go on", async () => {
  const all = ["/good", "/404", "/401", "/large"];
  for (const path of all) web.pages[path] = page("Page", `text of ${path}`);
  for (const path of all) await device.keep(web.url + path);
  web.pages["/good"] = page("Page", "two");
  web.pages["/404"] = (_, r) => void r.writeHead(404).end();
  web.pages["/401"] = (_, r) => void r.writeHead(401).end();
  web.pages["/large"] = `<!doctype html><main>${"x".repeat(9 * 1024 * 1024)}</main>`;

  place.clock(5);
  await device.check();
  expect((await device.copy(`${web.url}/good`)).text).toContain("two");
  for (const [path, kind] of [
    ["/404", "gone"],
    ["/401", "login"],
    ["/large", "failed"],
  ] as const) {
    const copy = await device.copy(web.url + path);
    expect(copy.text, path).toContain(`text of ${path}`);
    expect(troubleOf(copy)?.kind, path).toBe(kind);
    expect(await device.versions(web.url + path)).toHaveLength(1);
  }
  expect(await device.keep(`${web.url}/404`)).toContain("NOT UP TO DATE");

  for (const path of all) web.pages[path] = page("Page", `new text of ${path}`);
  place.clock(10);
  await device.check();
  for (const path of all) {
    const copy = await device.copy(web.url + path);
    expect(copy.text, path).toContain(`new text of ${path}`);
    expect(troubleOf(copy), path).toBeUndefined();
  }
});

test("what is not the page does not stop an unchanged page from being recognised later", async () => {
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
  await device.keep(url);
  // What a crash leaves behind: the server's name of a text that was never stored.
  device.database((db) =>
    db.prepare(`UPDATE pages SET etag = '"two"', tagged = 'ffffffff' WHERE url = ?`).run(url),
  );
  text = "two";
  place.clock(5);
  await device.check();
  expect((await device.copy(url)).text).toContain("two");
  // After an error, an unchanged page is fine again. The day is known, without a second text.
  isDown = true;
  place.clock(10);
  await device.check();
  expect(troubleOf(await device.copy(url))).toBeDefined();
  isDown = false;
  place.clock(29);
  await device.check();
  expect(await device.at(url, place.day(29 / 24))).toMatch(/it said this \(checked/);
  expect(await device.versions(url)).toHaveLength(2);
  expect(troubleOf(await device.copy(url))).toBeUndefined();
  expect(unchanged).toBe(1);
});
