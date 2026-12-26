import * as fs from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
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
    const temp = `${target}.${randomUUID()}`;
    await fs.writeFile(temp, content, { flush: true });
    await fs.rename(temp, target);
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
    await fs.rm(this.#path(key), { force: true });
  }
}

export interface S3Options {
  /** Including the bucket, for example `https://s3.eu-central-1.amazonaws.com/my-bucket`. */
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
    });
    this.#base = `${options.url.replace(/\/$/, "")}/${options.prefix ?? ""}`;
  }

  async #request(method: string, key: string, body?: Uint8Array): Promise<Response> {
    const init = body ? { method, body: body as Uint8Array<ArrayBuffer> } : { method };
    const response = await this.#client.fetch(this.#base + key, init);
    if (response.ok || (response.status === 404 && method !== "PUT")) return response;
    const detail = (await response.text()).slice(0, 300);
    throw new Error(`Object storage answered ${response.status} to ${method}: ${detail}`);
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
