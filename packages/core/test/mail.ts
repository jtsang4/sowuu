import * as fs from "node:fs";
import { join } from "node:path";
import type { ExtensionManifest } from "@sowuu/sdk";
import { expect } from "vite-plus/test";
import type { Core } from "../src/core.ts";
import { commitAll, eventually, files, startCore, startServer } from "./helpers.ts";

/** Reads what it has to say from a directory of its device, as a login of that device would. */
export const COLLECTOR = `
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defineCollector, Unavailable } from "@sowuu/sdk";
export default defineCollector((ctx) => {
  const { slug } = ctx.device;
  appendFileSync(join(DIR, "loaded"), slug + "\\n");
  const account = () => {
    const login = join(DIR, slug + ".login");
    if (!existsSync(login)) throw new Unavailable("Nobody is logged in to Mail");
    return readFileSync(login, "utf8");
  };
  const source = (id, writes, perDevice) => ctx.source({
    id, title: id, interval: 3600, relation: "own", writes, perDevice,
    async changes() {
      return { items: [{ id: perDevice ? slug : "one", version: account() }] };
    },
    async fetch({ version }) { return { title: "Mail", body: version }; },
  });
  source("inbox", "mail", false);
  source("sent", "sent", true);
  ctx.action("mail", "reply", {
    title: "Reply",
    input: { text: { type: "text", required: true } },
    run({ input }) {
      const from = account();
      appendFileSync(join(DIR, "outbox"), from + ": " + input.text + "\\n");
      return { set: { answered: true } };
    },
  });
});`;
export const TYPES = `
import { defineTypes } from "@sowuu/sdk";
export default defineTypes((ctx) => ctx.type({
  id: "mail", title: "Mail",
  actions: { archive: { title: "Archive", run: () => ({ set: { archived: true } }) } },
}));`;

export interface Shape {
  name?: string;
  owns?: string[];
  os?: string[];
  collector?: string;
  types?: string;
  settings?: ExtensionManifest["settings"];
}

/** An extension in a Git repository, which every device can install. */
export function publish(dir: string, shape: Shape = {}): string {
  const {
    name = "mail",
    owns = ["mail", "sent"],
    os,
    collector = COLLECTOR,
    types = TYPES,
    settings,
  } = shape;
  const repo = join(dir, "repos", name);
  const manifest = {
    title: name,
    api: 1,
    collector: "collector.ts",
    types: "types.ts",
    owns,
    settings,
  };
  files(repo, {
    "package.json": { name, version: "1.0.0", ...(os && { os }), sowuu: manifest },
    "collector.ts": collector.replaceAll("DIR", JSON.stringify(dir)),
    "types.ts": types,
  });
  commitAll(repo, "change");
  return `git:file://${repo}`;
}
export const logIn = (dir: string, device: string, account = device) =>
  fs.writeFileSync(join(dir, `${device}.login`), account);
/** On which devices the collector has been started. */
export const loaded = (dir: string) =>
  new Set(fs.readFileSync(join(dir, "loaded"), "utf8").match(/\w+/g));
export const install = async (core: Core, source: string) =>
  core.installExtension(await core.inspectExtension({ source }));
export const extension = (core: Core, id = "mail") =>
  core.listExtensions().find((e) => e.id === id);
export const inbox = (core: Core) => core.listSubscriptions().find((s) => s.source === "inbox");
export const collectors = (core: Core, source = "inbox") =>
  core
    .listSubscriptions()
    .find((s) => s.source === source)
    ?.collectors.map(({ name, leaving }) => (leaving ? `${name} until then` : name))
    .sort();
export const body = (core: Core, path: string) =>
  core.read({ uri: `sowuu://personal/${path}` })?.body;
export const idOf = (core: Core) => core.store.device.id;
export const uri = "sowuu://personal/mail/one";

export async function twoDevices(dir: string) {
  const [laptop, server] = await Promise.all([startCore(dir, "laptop"), startCore(dir, "server")]);
  const join = async () => {
    await laptop.connect(await startServer(dir, "sync"));
    await server.join({ invite: await laptop.invite() });
  };
  return { laptop, server, join };
}

/** Both can choose each other. */
export const met = (...cores: Core[]) =>
  eventually(() => {
    for (const core of cores) expect(core.status().devices).toHaveLength(cores.length);
  });
