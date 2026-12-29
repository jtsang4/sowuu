import * as fs from "node:fs";
import { expect, test } from "vite-plus/test";
import type { Core } from "../src/core.ts";
import { eventually, startCore, tempDir } from "./helpers.ts";
import {
  publish,
  logIn,
  loaded,
  install,
  extension,
  inbox,
  collectors,
  body,
  idOf,
  uri,
  twoDevices,
  met,
} from "./mail.ts";

test("one device collects, and the other uses everything without running the collector", async () => {
  const dir = tempDir();
  const { laptop, server, join } = await twoDevices(dir);
  logIn(dir, "laptop");
  await install(laptop, publish(dir));
  await join();
  await laptop.subscribe({ extension: "mail", source: "inbox" });
  await eventually(() => {
    expect(extension(server)?.state).toBe("ready");
    expect(body(server, "mail/one")).toBe("laptop\n");
    expect(collectors(server)).toEqual(["laptop"]);
  });
  expect(inbox(server)).toMatchObject({ here: false, title: "inbox" });
  expect((await server.sources()).map((s) => s.id)).toContain("inbox");
  await server.act({ target: uri, action: "archive" });
  expect(server.read({ uri })?.meta).toMatchObject({ archived: true });
  await eventually(() => expect(laptop.read({ uri })?.meta).toMatchObject({ archived: true }));
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(loaded(dir)).toEqual(new Set(["laptop"]));
});

test("an action that needs a login works where there is one, and says so where there is none", async () => {
  const dir = tempDir();
  const { laptop, server, join } = await twoDevices(dir);
  logIn(dir, "laptop");
  await install(laptop, publish(dir));
  await join();
  await laptop.subscribe({ extension: "mail", source: "inbox" });
  await eventually(() => {
    expect(extension(server)?.state).toBe("ready");
    expect(body(server, "mail/one")).toBe("laptop\n");
  });
  const reply = { target: uri, action: "reply", input: { text: "Yes" } };
  await expect(server.act(reply)).rejects.toThrow(
    "This device cannot do it: Nobody is logged in to Mail",
  );
  await laptop.act(reply);
  expect(fs.readFileSync(`${dir}/outbox`, "utf8")).toBe("laptop: Yes\n");
  await eventually(() => expect(server.read({ uri })?.meta).toMatchObject({ answered: true }));
});

test("a new collector takes over only after it has succeeded", async () => {
  const dir = tempDir();
  const { laptop, server, join } = await twoDevices(dir);
  logIn(dir, "laptop");
  await install(laptop, publish(dir));
  await join();
  const { id } = await laptop.subscribe({ extension: "mail", source: "inbox" });
  await met(laptop, server);
  await eventually(() => expect(body(server, "mail/one")).toBe("laptop\n"));

  laptop.updateSubscription({ id, devices: [idOf(server)] });
  const trouble = { kind: "unavailable", message: "Nobody is logged in to Mail" };
  await eventually(() => {
    expect(laptop.status().needs).toMatchObject([{ id, device: "server", ...trouble }]);
    expect(server.status().needs).toMatchObject([{ id, device: null, ...trouble }]);
  });
  for (const core of [laptop, server]) {
    expect(collectors(core)).toEqual(["laptop until then", "server"]);
  }
  logIn(dir, "laptop", "laptop goes on");
  await laptop.runSubscription({ id });
  await eventually(() => expect(body(server, "mail/one")).toBe("laptop goes on\n"));

  logIn(dir, "server");
  await server.runSubscription({ id });
  await eventually(() => {
    expect(body(laptop, "mail/one")).toBe("server\n");
    for (const core of [laptop, server]) {
      expect(collectors(core)).toEqual(["server"]);
      expect(core.status().needs).toEqual([]);
    }
  });
  await expect(laptop.runSubscription({ id })).rejects.toThrow("This device does not collect it");
  expect(() => laptop.updateSubscription({ id, devices: [] })).toThrow("at least one device");
  expect(() => laptop.updateSubscription({ id, devices: ["x"] })).toThrow('no device "x"');

  // Whoever changes their mind before that goes back to the one that works.
  fs.rmSync(`${dir}/laptop.login`);
  server.updateSubscription({ id, devices: [idOf(laptop)] });
  expect(collectors(server)).toEqual(["laptop", "server until then"]);
  server.updateSubscription({ id, devices: [idOf(server)] });
  expect(collectors(server)).toEqual(["server"]);
});

test("nobody collects for a device that left or was removed until the user chooses", async () => {
  const dir = tempDir();
  const { laptop, server, join } = await twoDevices(dir);
  logIn(dir, "server");
  logIn(dir, "laptop");
  await install(server, publish(dir));
  await join();
  const { id } = await server.subscribe({ extension: "mail", source: "inbox" });
  await eventually(() => expect(collectors(laptop)).toEqual(["server"]));
  await server.disconnect();
  await eventually(() => {
    expect(collectors(laptop)).toEqual([]);
    expect(laptop.status().needs).toMatchObject([{ id, device: null, kind: "nobody" }]);
    expect(laptop.status().devices).toHaveLength(1);
  });
  expect((await laptop.devices()).find((d) => d.name === "server")).toMatchObject({ left: true });
  await laptop.revoke({ device: idOf(server) });
  expect(inbox(laptop)).toMatchObject({ devices: [], collectors: [] });
  laptop.updateSubscription({ id, devices: [idOf(laptop)] });
  await eventually(() => expect(body(laptop, "mail/one")).toBe("laptop\n"));
  expect(laptop.status().needs).toEqual([]);
});

test("two devices that collect the same do not disturb each other", async () => {
  const dir = tempDir();
  const { laptop, server, join } = await twoDevices(dir);
  logIn(dir, "laptop");
  logIn(dir, "server");
  await install(laptop, publish(dir));
  await join();
  const request = { extension: "mail", source: "inbox" };
  const { id } = await laptop.subscribe(request);
  await eventually(() => {
    expect(inbox(server)?.id).toBe(id);
    expect(extension(server)?.state).toBe("ready");
  });
  expect(await server.subscribe(request)).toMatchObject({ id, here: true });
  await eventually(() => expect(collectors(laptop)).toEqual(["laptop", "server"]));

  // Both write the same address at the same time, again and again. That is no conflict, and it ends.
  for (const round of ["one", "two", "three"]) {
    logIn(dir, "laptop", `laptop ${round}`);
    logIn(dir, "server", `server ${round}`);
    await Promise.all([laptop.runSubscription({ id }), server.runSubscription({ id })]);
  }
  const settled = async () => {
    await Promise.all([laptop.sync(), server.sync()]);
    const [a, b] = [laptop.read({ uri }), server.read({ uri })];
    expect(a?.revision).toBe(b?.revision);
    expect(a?.body).toMatch(/^(laptop|server) three\n$/);
    return a?.revision;
  };
  const last = await eventually(settled);
  await laptop.runSubscription({ id });
  await server.runSubscription({ id });
  expect(await eventually(settled)).toBe(last);
  for (const core of [laptop, server]) {
    expect(core.status()).toMatchObject({ conflicts: [], notices: [] });
  }
  // The one that stays has shown that it can do it, so nobody has to wait.
  laptop.updateSubscription({ id, devices: [idOf(server)] });
  expect(collectors(laptop)).toEqual(["server"]);
});

test("every device collects its own data, also one that joins later, unless it is left out", async () => {
  const dir = tempDir();
  const { laptop, server, join } = await twoDevices(dir);
  logIn(dir, "laptop");
  logIn(dir, "server");
  const source = publish(dir);
  // Both had the extension and the subscription before they knew each other.
  await Promise.all([install(laptop, source), install(server, source)]);
  const request = { extension: "mail", source: "sent" };
  await Promise.all([laptop.subscribe(request), server.subscribe(request)]);
  await join();
  const own = (core: Core) =>
    new Set(core.list({ prefix: "sent" }).map((r) => r.uri.split("/").at(-1)));
  await eventually(() => {
    const [a, b] = [laptop.listSubscriptions(), server.listSubscriptions()];
    expect(a).toHaveLength(1);
    expect(b.map((s) => s.id)).toEqual(a.map((s) => s.id));
    for (const core of [laptop, server]) {
      expect(own(core)).toEqual(new Set(["laptop", "server"]));
      expect(collectors(core, "sent")).toEqual(["laptop", "server"]);
    }
  });

  const { id } = server.listSubscriptions()[0]!;
  laptop.updateSubscription({ id, devices: [idOf(laptop)] });
  await eventually(() => expect(collectors(server, "sent")).toEqual(["laptop"]));
  await expect(server.runSubscription({ id })).rejects.toThrow("does not collect it");
  await expect(laptop.runSubscription({ id })).resolves.toMatchObject({ error: null });

  // Nobody chose this one, but it has data of its own too.
  const work = await startCore(dir, "work");
  logIn(dir, "work");
  await work.join({ invite: await laptop.invite() });
  await eventually(() => {
    expect(own(laptop)).toEqual(new Set(["laptop", "server", "work"]));
    expect(collectors(laptop, "sent")).toEqual(["laptop", "work"]);
  });
  // A device that has none of this data is no problem for the user.
  fs.rmSync(`${dir}/work.login`);
  await expect(work.runSubscription({ id })).rejects.toThrow("Nobody is logged in");
  for (const core of [laptop, work]) expect(core.status().needs).toEqual([]);

  await laptop.unsubscribe({ id });
  await eventually(() => expect(server.listSubscriptions()).toEqual([]));
});
