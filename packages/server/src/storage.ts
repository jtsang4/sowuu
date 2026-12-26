import * as fs from "node:fs/promises";
import { dirname, join } from "node:path";
import { AwsClient } from "aws4fetch";

/** Where sealed content is kept. Keys look like `<space>/<blob>`. */
export interface BlobStorage {
  put(key: string, content: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  delete(key: string): Promise<void>;
}

export class DiskStorage implements BlobStorage {
  readonly #dir: string;

  constructor(dir: string) {
    this.#dir = dir;
  }

  #path(key: string): string {
    const [space, blob] = key.split("/") as [string, string];
    return join(this.#dir, space, blob.slice(0, 2), blob);
  }

  async put(key: string, content: Uint8Array): Promise<void> {
    const target = this.#path(key);
    await fs.mkdir(dirname(target), { recursive: true });
    const temp = `${target}.tmp`;
    try {
      await fs.writeFile(temp, content, { flush: true });
      await fs.rename(temp, target);
    } catch (error) {
      await fs.rm(temp, { force: true });
      throw error;
    }
  }

  async get(key: string): Promise<Uint8Array | null> {
    try {
      return await fs.readFile(this.#path(key));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    const target = this.#path(key);
    await fs.rm(`${target}.tmp`, { force: true });
    await fs.rm(target, { force: true });
  }
}

export interface S3Options {
  /** Endpoint including the bucket. */
  url: string;
  accessKeyId: string;
  secretAccessKey: string;
  region?: string;
  prefix?: string;
}

export class S3Storage implements BlobStorage {
  readonly #client: AwsClient;
  readonly #base: string;

  constructor(options: S3Options) {
    this.#client = new AwsClient({
      accessKeyId: options.accessKeyId,
      secretAccessKey: options.secretAccessKey,
      region: options.region ?? "auto",
      service: "s3",
      retries: 0,
    });
    const base = new URL(options.url);
    if (
      !["http:", "https:"].includes(base.protocol) ||
      base.search ||
      base.hash ||
      base.username ||
      base.password
    ) {
      throw new Error("Use an HTTP or HTTPS bucket URL without credentials, query or fragment");
    }
    const prefix = (options.prefix ?? "").split("/").map(encodeURIComponent).join("/");
    this.#base = `${options.url.replace(/\/$/, "")}/${prefix}`;
  }

  async #request(method: string, key: string, body?: Uint8Array): Promise<Response> {
    const init = body ? { method, body: body as Uint8Array<ArrayBuffer> } : { method };
    const response = await this.#client.fetch(this.#base + key, {
      ...init,
      signal: AbortSignal.timeout(60_000),
      redirect: "error",
    });
    if (response.ok) return response;
    await response.body?.cancel();
    if (response.status === 404 && method === "GET") return response;
    throw new Error(`Object storage answered ${response.status} to ${method}`);
  }

  async put(key: string, content: Uint8Array): Promise<void> {
    await (await this.#request("PUT", key, content)).arrayBuffer();
  }

  async get(key: string): Promise<Uint8Array | null> {
    const response = await this.#request("GET", key);
    return response.status === 404 ? null : new Uint8Array(await response.arrayBuffer());
  }

  async delete(key: string): Promise<void> {
    await (await this.#request("DELETE", key)).arrayBuffer();
  }
}
