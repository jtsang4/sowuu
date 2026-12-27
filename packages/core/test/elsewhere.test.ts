import * as fs from "node:fs";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import type { Core } from "../src/core.ts";
import { commitAll, eventually, files, startCore, startServer, tempDir } from "./helpers.ts";

/** Reads what it has to say from a directory of its device, as a login of that device would. */
const CODE = `
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defineBackend, Unavailable } from "@sowuu/sdk";
export default defineBackend((ctx) => {
  const login = join(DIR, ctx.device.slug + ".login");
  const account = () => {
    if (!existsSync(login)) throw new Unavailable("Nobody is logged in to Mail");
    return readFileSync(login, "utf8");
  };
  const source = (id, writes, perDevice) => ctx.source({
    id, title: id, interval: 3600, relation: "own", writes, perDevice,
    async changes() {
      return { items: [{ id: perDevice ? ctx.device.slug : "one", version: account() }] };
    },
    async fetch({ version }) { return { title: "Mail", body: version }; },
  });
  source("inbox", "mail", false);
  source("sent", "sent", true);
  ctx.type({
    id: "mail", title: "Mail",
    actions: { archive: { title: "Archive", run: () => ({ meta: { archived: true } }) } },
  });
});`;

interface Shape {
  name?: string;
  owns?: string[];
  permissions?: object;
  os?: string[];
  code?: string;
}

/** An extension in a Git repository, which every device can install. */
function publish(dir: string, shape: Shape = {}): string {
  const { name = "mail", owns = ["mail", "sent"], permissions, os, code = CODE } = shape;
  const repo = join(dir, "repos", name);
  files(repo, {
    "package.json": {
      name,
      version: "1.0.0",
      ...(os && { os }),
      sowuu: { title: name, api: 1, backend: "index.ts", owns, permissions },
    },
    "index.ts": code.replace("DIR", JSON.stringify(dir)),
  });
  commitAll(repo, "change");
  return `git:file://${repo}`;
}
const logIn = (dir: string, device: string, account = device) =>
  fs.writeFileSync(join(dir, `${device}.login`), account);
const install = async (core: Core, source: string) =>
  core.installExtension(await core.inspectExtension({ source }));
const extension = (core: Core, id = "mail") => core.listExtensions().find((e) => e.id === id);
const inbox = (core: Core) => core.listSubscriptions().find((s) => s.source === "inbox");
const body = (core: Core, path: string) => core.read({ uri: `sowuu://personal/${path}` })?.body;

async function twoDevices(dir: string) {
  const [laptop, server] = await Promise.all([startCore(dir, "laptop"), startCore(dir, "server")]);
  const join = async () => {
    await laptop.connect(await startServer(dir, "sync"));
    await server.join({ invite: await laptop.invite() });
  };
  return { laptop, server, join };
}

test("a device without the login keeps what the other one pulls, and cannot take over", async () => {
  const dir = tempDir();
  const { laptop, server, join } = await twoDevices(dir);
  logIn(dir, "laptop");
  await install(laptop, publish(dir));
  await join();
  await laptop.subscribe({ extension: "mail", source: "inbox" });
  await eventually(() => {
    expect(extension(server)?.state).toBe("running");
    expect(body(server, "mail/one")).toBe("laptop\n");
    expect(inbox(server)).toMatchObject({ here: false, deviceName: "laptop" });
  });
  const { id } = inbox(server)!;
  await expect(server.updateSubscription({ id, device: "here" })).rejects.toThrow(
    "This device cannot pull it: Nobody is logged in to Mail",
  );
  expect(inbox(server)).toMatchObject({ here: false });

  // The login of the device that pulls expires. The other one learns it and says what to do.
  fs.rmSync(`${dir}/laptop.login`);
  await expect(laptop.runSubscription({ id })).rejects.toThrow("Nobody is logged in");
  expect(inbox(laptop)?.state).toMatchObject({ unavailable: true, failures: 0 });
  const trouble = { kind: "unavailable", message: "Nobody is logged in to Mail" };
  await eventually(() => {
    expect(inbox(server)?.elsewhere).toEqual([{ device: "laptop", ...trouble }]);
    expect(server.status().needs).toMatchObject([{ id, device: "laptop", ...trouble }]);
    expect(laptop.status().needs).toMatchObject([{ id, device: null, ...trouble }]);
  });

  logIn(dir, "server");
  await server.updateSubscription({ id, device: "here" });
  await eventually(() => {
    expect(body(laptop, "mail/one")).toBe("server\n");
    expect(inbox(laptop)).toMatchObject({ here: false, deviceName: "server", elsewhere: [] });
    for (const core of [laptop, server]) expect(core.status().needs).toEqual([]);
  });

  // Whoever leaves does nothing for the others any more.
  await server.disconnect();
  await eventually(() => {
    expect(inbox(laptop)).toMatchObject({ device: "nobody" });
    expect(laptop.status().needs).toMatchObject([{ id, device: null, kind: "nobody" }]);
  });
  expect((await laptop.devices()).find((d) => d.name === "server")).toMatchObject({ left: true });
  logIn(dir, "laptop", "laptop again");
  expect(await laptop.subscribe({ extension: "mail", source: "inbox" })).toMatchObject({
    id,
    here: true,
  });
  await eventually(() => expect(body(laptop, "mail/one")).toBe("laptop again\n"));
  expect(laptop.status().needs).toEqual([]);
});

test("nobody does the work of a removed device until the user chooses", async () => {
  const dir = tempDir();
  const { laptop, server, join } = await twoDevices(dir);
  logIn(dir, "server");
  await install(server, publish(dir));
  await join();
  await server.subscribe({ extension: "mail", source: "inbox" });
  await eventually(() => expect(inbox(laptop)?.deviceName).toBe("server"));
  await laptop.revoke({ device: server.store.device.id });
  expect(inbox(laptop)).toMatchObject({ device: "nobody", here: false });
  await eventually(() => expect(extension(laptop)?.processorsOn).toBe("nobody"));
  expect(laptop.status().needs).toMatchObject([{ kind: "nobody", subject: "subscription" }]);
});

test("both accounts can be pulled when the user says so", async () => {
  const dir = tempDir();
  const { laptop, server, join } = await twoDevices(dir);
  logIn(dir, "laptop");
  logIn(dir, "server");
  await install(laptop, publish(dir));
  await join();
  const request = { extension: "mail", source: "inbox" };
  const first = await laptop.subscribe(request);
  await eventually(() => {
    expect(inbox(server)?.id).toBe(first.id);
    expect(extension(server)?.state).toBe("running");
  });
  expect(await server.subscribe(request)).toMatchObject({ id: first.id, here: false });
  const second = await server.subscribe({ ...request, also: true });
  expect(second.here).toBe(true);
  expect(second.id).not.toBe(first.id);
  expect(await server.subscribe({ ...request, also: true })).toMatchObject({ id: second.id });

  // Both write the same address at the same time, again and again. That is no conflict, and it ends.
  for (const round of ["one", "two", "three"]) {
    logIn(dir, "laptop", `laptop ${round}`);
    logIn(dir, "server", `server ${round}`);
    await Promise.all([
      laptop.runSubscription({ id: first.id }),
      server.runSubscription({ id: second.id }),
    ]);
  }
  const uri = "sowuu://personal/mail/one";
  const settled = async () => {
    await Promise.all([laptop.sync(), server.sync()]);
    const [a, b] = [laptop.read({ uri }), server.read({ uri })];
    expect(a?.revision).toBe(b?.revision);
    expect(a?.body).toMatch(/^(laptop|server) three\n$/);
    return a?.revision;
  };
  const last = await eventually(settled);
  await laptop.runSubscription({ id: first.id });
  await server.runSubscription({ id: second.id });
  expect(await eventually(settled)).toBe(last);
  for (const core of [laptop, server]) {
    expect(core.status()).toMatchObject({ conflicts: [], notices: [] });
  }
});

test("data of each device: a pause for one of them, and one entry for all", async () => {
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
  await eventually(() => {
    const [a, b] = [laptop.listSubscriptions(), server.listSubscriptions()];
    expect(a).toHaveLength(1);
    expect(b.map((s) => s.id)).toEqual(a.map((s) => s.id));
    for (const core of [laptop, server]) {
      expect(
        core
          .list({ prefix: "sent" })
          .map((r) => r.uri.split("/").at(-1))
          .toSorted((x, y) => (x! < y! ? -1 : 1)),
      ).toEqual(["laptop", "server"]);
    }
  });

  const { id } = server.listSubscriptions()[0]!;
  await server.updateSubscription({ id, pausedHere: true });
  await expect(server.runSubscription({ id })).rejects.toThrow("paused on this device");
  await expect(laptop.runSubscription({ id })).resolves.toMatchObject({ error: null });
  await eventually(() => {
    expect(laptop.listSubscriptions()).toMatchObject([
      { pausedHere: false, elsewhere: [{ device: "server", kind: "paused" }] },
    ]);
  });
  // A device that has none of this data is no problem for the user.
  expect(laptop.status().needs).toEqual([]);

  laptop.unsubscribe({ id });
  await eventually(() => expect(server.listSubscriptions()).toEqual([]));
});

test("an extension that is off on one device goes on elsewhere", async () => {
  const dir = tempDir();
  const { laptop, server, join } = await twoDevices(dir);
  logIn(dir, "laptop");
  await install(laptop, publish(dir));
  await join();
  await laptop.subscribe({ extension: "mail", source: "inbox" });
  const uri = "sowuu://personal/mail/one";
  await eventually(() => {
    expect(extension(server)?.state).toBe("running");
    expect(server.read({ uri })).not.toBeNull();
  });
  await server.enableExtension({ id: "mail", enabled: false, here: true });
  expect(extension(server)).toMatchObject({ state: "disabled", enabled: true, offHere: true });
  await expect(server.act({ target: uri, action: "archive" })).rejects.toThrow(
    'The extension "mail" is not active on this device: The extension is turned off',
  );
  await eventually(() => {
    expect(extension(laptop)?.elsewhere).toEqual([{ device: "server", kind: "off" }]);
  });
  expect(extension(laptop)?.state).toBe("running");
  // An update made elsewhere does not turn it on again.
  publish(dir, { code: `${CODE}\n// 2` });
  await laptop.installExtension((await laptop.findExtensionUpdate({ id: "mail" }))!);
  await laptop.sync();
  await server.sync();
  await eventually(() => expect(server.status().spaces[0]).toMatchObject({ state: "idle" }));
  expect(extension(server)).toMatchObject({ state: "disabled", offHere: true });

  await server.enableExtension({ id: "mail", enabled: true, here: true });
  expect(extension(server)?.state).toBe("running");
  await laptop.enableExtension({ id: "mail", enabled: false });
  await eventually(() => {
    expect(extension(server)).toMatchObject({ state: "disabled", enabled: false, offHere: false });
  });
  await expect(server.enableExtension({ id: "mail", enabled: true, here: true })).rejects.toThrow(
    "off on all devices",
  );
});

test("a device can ask before it runs what another one installed or extended", async () => {
  const dir = tempDir();
  const { laptop, server, join } = await twoDevices(dir);
  server.configure({ askExtensions: true });
  await install(laptop, publish(dir, { permissions: { network: ["a.example.com"] } }));
  await join();
  await eventually(() => {
    expect(extension(server)).toMatchObject({
      state: "waiting",
      added: ["network: a.example.com"],
    });
    expect(server.status().needs).toMatchObject([{ id: "mail", kind: "waiting" }]);
    expect(extension(laptop)?.elsewhere).toEqual([{ device: "server", kind: "waiting" }]);
  });
  expect(await server.approveExtension({ id: "mail" })).toMatchObject({ state: "running" });

  const update = async (shape: Shape) => {
    publish(dir, shape);
    await laptop.installExtension((await laptop.findExtensionUpdate({ id: "mail" }))!);
    const commit = () => extension(laptop)?.build;
    expect(commit()).toBeTruthy();
  };
  const before = extension(server)!.build;
  // Nothing new to agree to.
  await update({ permissions: { network: ["a.example.com"] }, code: `${CODE}\n// 2` });
  await eventually(() => {
    expect(extension(server)).toMatchObject({ state: "running" });
    expect(extension(server)?.build).not.toBe(before);
  });
  await update({ permissions: { network: ["a.example.com", "b.example.com"] } });
  await eventually(() => {
    expect(extension(server)).toMatchObject({
      state: "waiting",
      added: ["network: b.example.com"],
    });
  });
  // Whoever does not want to be asked any more does not have to answer.
  server.configure({ askExtensions: false });
  await eventually(() => expect(extension(server)?.state).toBe("running"));
});

test("an extension for another system is refused here and reported from elsewhere", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  const other = process.platform === "win32" ? "darwin" : "win32";
  await expect(install(core, publish(dir, { os: [other] }))).rejects.toThrow(
    /system|Windows|macOS/,
  );
  await expect(install(core, publish(dir, { os: [`!${other}`] }))).resolves.toMatchObject({
    state: "running",
  });
});

test("of two extensions that write to the same place the same one runs on every device", async () => {
  const dir = tempDir();
  const { laptop, server, join } = await twoDevices(dir);
  const code = `import { defineBackend } from "@sowuu/sdk"; export default defineBackend(() => {});`;
  await install(laptop, publish(dir, { name: "one-crm", owns: ["crm"], code }));
  await install(server, publish(dir, { name: "two-crm", owns: ["crm/person"], code }));
  await join();
  await eventually(() => {
    for (const core of [laptop, server]) {
      expect(extension(core, "one-crm")).toMatchObject({ state: "running" });
      expect(extension(core, "two-crm")).toMatchObject({
        state: "failed",
        error: expect.stringContaining("already belongs to one-crm"),
      });
    }
  });
  await server.removeExtension({ id: "one-crm" });
  await eventually(() => {
    for (const core of [laptop, server]) {
      expect(extension(core, "two-crm")).toMatchObject({ state: "running" });
    }
  });
});

test("a source for each device has to say in its IDs which device it is", async () => {
  const dir = tempDir();
  const core = await startCore(dir, "laptop");
  logIn(dir, "laptop");
  const code = CODE.replace("perDevice ? ctx.device.slug", 'perDevice ? "all"');
  await install(core, publish(dir, { code }));
  const { id } = await core.subscribe({ extension: "mail", source: "sent" });
  await expect(core.runSubscription({ id })).rejects.toThrow("other devices would overwrite it");
  expect(core.list({ prefix: "sent" })).toEqual([]);
});
