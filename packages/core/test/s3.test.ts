import { execFileSync, spawn } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer, request } from "node:http";
import type { IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { S3Storage, SyncServer } from "@sowuu/server";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { CHUNK } from "../src/blobs.ts";
import { Api, SpaceApi } from "../src/sync/api.ts";
import type { Store } from "../src/store.ts";
import { createSigningKeys, parseInvite } from "../src/sync/crypto.ts";
import { createSpace, joinSpace, SpaceSync } from "../src/sync/space.ts";
import { openStore, tempDir } from "./helpers.ts";

const host = "127.0.0.1";
const access = randomBytes(12).toString("hex");
const secret = randomBytes(24).toString("hex");
const region = "us-east-1";

function signed(req: IncomingMessage) {
  const date = String(req.headers["x-amz-date"]);
  const day = date.slice(0, 8);
  const scope = `${day}/${region}/s3/aws4_request`;
  const headers = "host;x-amz-content-sha256;x-amz-date";
  const canonical = [
    req.method,
    req.url,
    "",
    `host:${req.headers.host}`,
    "x-amz-content-sha256:UNSIGNED-PAYLOAD",
    `x-amz-date:${date}`,
    "",
    headers,
    "UNSIGNED-PAYLOAD",
  ].join("\n");
  const hash = createHash("sha256").update(canonical).digest("hex");
  const key = scope
    .split("/")
    .reduce(
      (key, part) => createHmac("sha256", key).update(part).digest(),
      Buffer.from("AWS4" + secret) as Buffer,
    );
  const signature = createHmac("sha256", key)
    .update(`AWS4-HMAC-SHA256\n${date}\n${scope}\n${hash}`)
    .digest("hex");
  return (
    req.headers.authorization ===
    `AWS4-HMAC-SHA256 Credential=${access}/${scope}, SignedHeaders=${headers}, Signature=${signature}`
  );
}

async function bucket() {
  const objects = new Map<string, Buffer>();
  let offline = false;
  const http = createServer((req, res) => {
    const path = req.url!;
    if (offline) return res.writeHead(503).end();
    if (!signed(req)) return res.writeHead(403).end();
    if (!/^\/bucket\/test%2Bsync\/([\w-]{22}\/[\w-]{32}|health\/probe)$/.test(path))
      return res.writeHead(400).end();
    if (req.method === "PUT") {
      const chunks: Buffer[] = [];
      req.on("data", (data: Buffer) => chunks.push(data));
      req.on("end", () => {
        objects.set(path, Buffer.concat(chunks));
        res.end();
      });
    } else if (req.method === "GET" && objects.has(path)) res.end(objects.get(path));
    else if (req.method === "DELETE") {
      objects.delete(path);
      res.writeHead(204).end();
    } else res.writeHead(404).end();
  });
  http.listen(0, host);
  await once(http, "listening");
  const { port } = http.address() as AddressInfo;
  const url = `http://${host}:${port}/bucket/`;
  if (!process.env.SOWUU_TEST_S3) {
    onTestFinished(() => void http.close());
    return {
      url,
      outage: async (down: boolean) => {
        offline = down;
      },
    };
  }
  await new Promise<void>((resolve) => http.close(() => resolve()));
  const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8" }).trim();
  const id = docker(
    "run",
    "-d",
    "-p",
    `${host}:${port}:9000`,
    "-e",
    `RUSTFS_ACCESS_KEY=${access}`,
    "-e",
    `RUSTFS_SECRET_KEY=${secret}`,
    "rustfs/rustfs:1.1.0",
  );
  onTestFinished(() => void docker("rm", "-fv", id));
  const ready = () =>
    vi.waitFor(async () => expect((await fetch(`http://${host}:${port}/health`)).ok).toBe(true), {
      timeout: 15_000,
    });
  await ready();
  const signature = ["--aws-sigv4", `aws:amz:${region}:s3`, "--user", `${access}:${secret}`];
  execFileSync("curl", ["-fsS", "-X", "PUT", ...signature, url.replace(/\/$/, "")]);
  return {
    url,
    outage: async (down: boolean) => {
      docker(down ? "stop" : "start", id);
      if (!down) await ready();
    },
  };
}

test("two devices resume multi-chunk S3 sync after interruption, outage and server restart", async () => {
  const dir = tempDir();
  const storage = await bucket();
  const data = join(dir, "server");
  let port = 0;
  const start = async (key: string) => {
    const cli = join(import.meta.dirname, "../../cli/dist/main.mjs");
    const child = spawn(process.execPath, [cli, "server", "--data", data, "--port", String(port)], {
      env: {
        ...process.env,
        SOWUU_HOME: join(dir, "home"),
        SOWUU_S3_URL: storage.url,
        SOWUU_S3_REGION: region,
        SOWUU_S3_PREFIX: "test+sync/",
        SOWUU_S3_ACCESS_KEY_ID: access,
        SOWUU_S3_SECRET_ACCESS_KEY: key,
      },
    });
    const stopped = once(child, "exit");
    const stop = async () => {
      child.kill();
      await stopped;
    };
    onTestFinished(stop);
    let logs = "";
    child.stderr.on("data", (data: Buffer) => {
      logs += data.toString();
    });
    const [line] = await Promise.race([once(child.stdout, "data"), stopped]);
    const match = /127\.0\.0\.1:(\d+)/.exec(String(line));
    if (!match) throw new Error("Server failed to start");
    port = Number(match[1]);
    return { stop, logs: () => logs };
  };
  const invalid = await start(randomBytes(24).toString("hex"));
  const server = `http://${host}:${port}`;
  const a = openStore(join(dir, "a"), "device-one");
  const b = openStore(join(dir, "b"), "device-two");
  const token = readFileSync(join(data, "access-token"), "utf8").trim();
  const as = ({ device }: Store) => ({ device, signing: createSigningKeys() });
  const { membership } = await createSpace(server, token, "personal", as(a));
  const push = new SpaceSync(a, membership);
  const pull = new SpaceSync(b, await joinSpace(parseInvite(await push.invite()), as(b)));
  const path = "personal/note/large";
  const first = randomBytes(CHUNK + 1024);
  a.put(path, { "index.md": "one", "large.bin": first });
  await expect(push.sync()).rejects.toThrow();
  const health = async () => (await fetch(`${server}/health`)).json();
  expect(await health()).toMatchObject({ status: "failing", database: "ok", storage: "failing" });
  await invalid.stop();
  expect(invalid.logs()).toContain("403");
  const running = await start(secret);
  expect(await health()).toMatchObject({ status: "ok", storage: "ok" });
  const api = new SpaceApi(new Api(server), membership);
  let cut = "";
  const interrupted = new SpaceSync(a, membership, async (url, init) => {
    if (init?.method !== "PUT" || (init.body as Uint8Array).length < CHUNK) return fetch(url, init);
    cut = url.split("/").pop()!;
    const bytes = init.body as Uint8Array;
    const req = request(url, {
      method: "PUT",
      headers: { authorization: `Bearer ${membership.token}`, "content-length": bytes.length },
    });
    req.on("error", () => {});
    await new Promise<void>((resolve) => req.write(bytes.subarray(0, CHUNK / 2), () => resolve()));
    req.destroy();
    throw new Error("cut off");
  });
  await expect(interrupted.sync()).rejects.toThrow("cut off");
  expect(await api.missing([cut])).toEqual([cut]);
  await push.sync();
  await running.stop();
  const legacy = new DatabaseSync(join(data, "server.db"));
  legacy.exec(`ALTER TABLE commits DROP COLUMN transient; ALTER TABLE grants DROP COLUMN device;
    DROP TABLE marks;`);
  legacy.exec("PRAGMA user_version = 1;");
  legacy.close();
  const restarted = await start(secret);
  await pull.sync();
  expect(readFileSync(join(b.dirOf(path), "large.bin")).equals(first)).toBe(true);
  const second = randomBytes(CHUNK * 2 + 17);
  b.put(path, { "index.md": "two", "large.bin": second });
  await storage.outage(true);
  await expect(pull.sync()).rejects.toThrow();
  expect(pull.status().unsent).toBe(1);
  await storage.outage(false);
  await pull.sync();
  await push.sync();
  expect(readFileSync(join(a.dirOf(path), "large.bin")).equals(second)).toBe(true);

  const orphan = randomBytes(24).toString("base64url");
  await api.upload(orphan, randomBytes(100));
  await restarted.stop();
  const objects = new S3Storage({
    url: storage.url,
    accessKeyId: access,
    secretAccessKey: secret,
    region,
    prefix: "test+sync/",
  });
  const key = `${membership.space}/${orphan}`;
  const collector = new SyncServer({ dataDir: data, storage: objects });
  try {
    expect(await objects.get(key)).toHaveLength(100);
    expect(await collector.collectGarbage(Date.now() + 48 * 3600_000)).toBe(1);
    expect(await objects.get(key)).toBeNull();
  } finally {
    collector.close();
  }
});
