import type {
  Changes,
  CommitResult,
  DeviceInfo,
  Grant,
  Membership,
  MissingBlobs,
  NewCommit,
  OpenedGrant,
  SealedDevice,
} from "@sowuu/server/protocol";

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export class Api {
  readonly #server: string;
  readonly #fetch: Fetch;

  constructor(server: string, fetcher: Fetch = fetch) {
    this.#server = server.replace(/\/+$/, "");
    this.#fetch = fetcher;
  }

  async request(path: string, init: RequestInit & { token?: string } = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    if (init.token) headers.set("authorization", `Bearer ${init.token}`);
    const signal = init.signal ?? AbortSignal.timeout(120_000);
    return this.#fetch(`${this.#server}${path}`, { ...init, headers, signal });
  }

  async json<T>(
    path: string,
    init: RequestInit & { token?: string; json?: unknown } = {},
  ): Promise<T> {
    const { json, ...rest } = init;
    const request =
      json === undefined
        ? rest
        : {
            ...rest,
            method: rest.method ?? "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(json),
          };
    const response = await this.request(path, request);
    if (!response.ok) throw await errorFrom(response);
    return (await response.json()) as T;
  }

  async check(): Promise<void> {
    const response = await this.request("/v1").catch((error: unknown) => {
      throw new Error("No server answers at this address", { cause: error });
    });
    const info = (await response.json().catch(() => ({}))) as { service?: string };
    if (info.service !== "sowuu") throw new Error("There is no Sowuu server at this address");
  }

  createSpace(token: string, request: { space: string; device: SealedDevice; recovery: Grant }) {
    return this.json<Membership>("/v1/spaces", { token, json: request });
  }
  openGrant(request: { id: string; auth: string }) {
    return this.json<OpenedGrant>("/v1/grants/open", { json: request });
  }
  join(request: { id: string; auth: string; device: SealedDevice }) {
    return this.json<Membership>("/v1/join", { json: request });
  }
}

/** The API of one space, as one member device. */
export class SpaceApi {
  readonly #api: Api;
  readonly #base: string;
  readonly #token: string;

  constructor(api: Api, { space, token }: Membership) {
    this.#api = api;
    this.#base = `/v1/spaces/${space}`;
    this.#token = token;
  }

  #json<T>(path: string, init: { method?: string; json?: unknown } = {}): Promise<T> {
    return this.#api.json<T>(this.#base + path, { ...init, token: this.#token });
  }

  /** `newest` lets the server notice that it was restored from an older backup. */
  changes({
    seq,
    newest,
  }: {
    seq: number;
    newest?: { seq: number; revision: string };
  }): Promise<Changes> {
    const known = newest ? `&newest=${newest.seq}&revision=${newest.revision}` : "";
    return this.#json(`/changes?after=${seq}${known}`);
  }

  async commit(
    commit: NewCommit,
  ): Promise<CommitResult | ({ status: "incomplete" } & MissingBlobs)> {
    const response = await this.#api.request(`${this.#base}/commits`, {
      method: "POST",
      token: this.#token,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(commit),
    });
    if (response.ok || response.status === 409) return (await response.json()) as CommitResult;
    if (response.status === 422) {
      return { status: "incomplete", ...((await response.json()) as MissingBlobs) };
    }
    throw await errorFrom(response);
  }

  async isAccepted(revision: string): Promise<boolean> {
    try {
      await this.#json(`/revisions/${revision}`);
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return false;
      throw error;
    }
  }

  async missing(blobs: string[]): Promise<string[]> {
    return (await this.#json<MissingBlobs>("/blobs/missing", { json: { blobs } })).missing;
  }

  async upload(id: string, content: Uint8Array): Promise<void> {
    const response = await this.#api.request(`${this.#base}/blobs/${id}`, {
      method: "PUT",
      token: this.#token,
      body: content as Uint8Array<ArrayBuffer>,
    });
    if (!response.ok) throw await errorFrom(response);
    await response.arrayBuffer();
  }

  async download(id: string): Promise<Uint8Array> {
    const response = await this.#api.request(`${this.#base}/blobs/${id}`, { token: this.#token });
    if (!response.ok) throw await errorFrom(response);
    return new Uint8Array(await response.arrayBuffer());
  }

  grant(grant: Grant): Promise<unknown> {
    return this.#json("/grants", { json: grant });
  }

  async devices(): Promise<DeviceInfo[]> {
    return (await this.#json<{ devices: DeviceInfo[] }>("/devices")).devices;
  }

  revoke(device: string): Promise<unknown> {
    return this.#json(`/devices/${device}`, { method: "DELETE" });
  }

  /** Calls back whenever another device may have changed something. Returns when disconnected. */
  async listen(onChange: () => void, signal: AbortSignal): Promise<void> {
    const response = await this.#api.request(`${this.#base}/events`, {
      token: this.#token,
      signal,
    });
    if (!response.ok || !response.body) throw await errorFrom(response);
    // Whatever happened while disconnected went unnoticed.
    onChange();
    // The server pings every 25 seconds. Silence means the connection is dead.
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      let timer: NodeJS.Timeout | undefined;
      const silence = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("The connection went silent")), 60_000);
      });
      let read;
      try {
        read = await Promise.race([reader.read(), silence]);
      } catch (error) {
        void reader.cancel().catch(() => {});
        throw error;
      } finally {
        clearTimeout(timer);
      }
      if (read.done) return;
      buffer += decoder.decode(read.value, { stream: true });
      const events = buffer.split("\n\n");
      buffer = events.pop() as string;
      if (events.some((e) => /^data: ?\d/m.test(e))) onChange();
    }
  }
}

async function errorFrom(response: Response): Promise<ApiError> {
  const text = await response.text().catch(() => "");
  let message = text.slice(0, 300);
  try {
    message = (JSON.parse(text) as { error?: string }).error ?? message;
  } catch {
    // Not from Sowuu, for example a proxy's error page.
  }
  return new ApiError(response.status, message || `The server answered ${response.status}`);
}
