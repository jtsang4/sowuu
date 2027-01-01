import type {
  Changes,
  CommitResult,
  DeviceInfo,
  Grant,
  Membership,
  MissingBlobs,
  NewCommit,
  OpenedGrant,
  Place,
  SealedDevice,
  Usage,
} from "@sowuu/server/protocol";
import { MIN_PROTOCOL, PROTOCOL, serverInfoSchema } from "@sowuu/server/protocol";
import { PROBLEMS } from "../messages.ts";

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
  #checked?: Promise<void>;

  constructor(server: string, fetcher: Fetch = fetch) {
    this.#server = server.replace(/\/+$/, "");
    this.#fetch = fetcher;
  }

  async #send(url: string, init: RequestInit): Promise<Response> {
    const method = (init.method ?? "GET").toUpperCase();
    try {
      return await this.#fetch(url, init);
    } catch (error) {
      // A server can close an idle keep-alive socket right as fetch reuses it; retry safe reads once.
      if (method !== "GET" || init.signal?.aborted || !isClosedSocket(error)) throw error;
      return await this.#fetch(url, init);
    }
  }

  async request(path: string, init: RequestInit & { token?: string } = {}): Promise<Response> {
    await this.check();
    const headers = new Headers(init.headers);
    if (init.token) headers.set("authorization", `Bearer ${init.token}`);
    const signal = init.signal ?? AbortSignal.timeout(120_000);
    try {
      const response = await this.#send(`${this.#server}${path}`, { ...init, headers, signal });
      if (response.status >= 500) this.forgetProtocol();
      return response;
    } catch (error) {
      this.forgetProtocol();
      throw error;
    }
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
    if (!response.ok) throw await this.errorFrom(response);
    return (await response.json()) as T;
  }

  errorFrom(response: Response): Promise<ApiError> {
    return errorFrom(response, this.#server);
  }

  forgetProtocol(): void {
    this.#checked = undefined;
  }

  check(): Promise<void> {
    return (this.#checked ??= this.#check().catch((error) => {
      this.forgetProtocol();
      throw error;
    }));
  }

  async #check(): Promise<void> {
    const response = await this.#send(`${this.#server}/v1`, {
      signal: AbortSignal.timeout(120_000),
    }).catch((error: unknown) => {
      throw new Error("No server answers at this address", { cause: error });
    });
    if (response.status >= 500) throw await this.errorFrom(response);
    const info = serverInfoSchema.safeParse(await response.json().catch(() => null));
    if (!response.ok || !info.success) throw new Error("There is no Sowuu server at this address");
    // The first servers announced only the one protocol they spoke.
    const { protocol, minProtocol = protocol } = info.data;
    if (protocol < MIN_PROTOCOL) throw new Error(PROBLEMS.updateServer);
    if (minProtocol > PROTOCOL) throw new Error(PROBLEMS.updateDevice);
  }

  async spaceCount(token: string): Promise<number> {
    const response = await this.request("/v1/spaces", { token });
    if (response.status === 404 || response.status === 405) return 0;
    if (!response.ok) throw await this.errorFrom(response);
    return ((await response.json()) as { count?: number }).count ?? 0;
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
  changes({ seq, newest }: { seq: number; newest?: Place }): Promise<Changes> {
    const known = newest ? `&newest=${newest.seq}&mark=${newest.mark}` : "";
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
    throw await this.#api.errorFrom(response);
  }

  async isAccepted(revision: string): Promise<number | null> {
    try {
      return (await this.#json<{ seq: number }>(`/revisions/${revision}`)).seq;
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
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
    if (!response.ok) throw await this.#api.errorFrom(response);
    await response.arrayBuffer();
  }

  async download(id: string): Promise<Uint8Array> {
    const response = await this.#api.request(`${this.#base}/blobs/${id}`, { token: this.#token });
    if (!response.ok) throw await this.#api.errorFrom(response);
    return new Uint8Array(await response.arrayBuffer());
  }

  grant(grant: Grant): Promise<unknown> {
    return this.#json("/grants", { json: grant });
  }

  async devices(): Promise<DeviceInfo[]> {
    return (await this.#json<{ devices: DeviceInfo[] }>("/devices")).devices;
  }

  /** Null when the server is too old to say it. */
  async usage(): Promise<Usage | null> {
    try {
      return await this.#json<Usage>("/usage");
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  }

  revoke(device: string): Promise<unknown> {
    return this.#json(`/devices/${device}`, { method: "DELETE" });
  }

  /** Calls back whenever another device may have changed something. Returns when disconnected. */
  listen(onChange: () => void, signal: AbortSignal): Promise<void> {
    return this.#listen(onChange, signal).finally(() => this.#api.forgetProtocol());
  }

  async #listen(onChange: () => void, signal: AbortSignal): Promise<void> {
    const response = await this.#api.request(`${this.#base}/events`, {
      token: this.#token,
      signal,
    });
    if (!response.ok || !response.body) throw await this.#api.errorFrom(response);
    // The server may have been updated while we were disconnected.
    this.#api.forgetProtocol();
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

const CLOSED_SOCKET = new Set(["ECONNRESET", "EPIPE", "UND_ERR_SOCKET"]);

/** Whether fetch failed because a kept-alive connection closed before any answer arrived. */
function isClosedSocket(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current && typeof current === "object"; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && CLOSED_SOCKET.has(code)) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

async function errorFrom(response: Response, server: string): Promise<ApiError> {
  const text = await response.text().catch(() => "");
  try {
    const { error } = JSON.parse(text) as { error?: unknown };
    if (typeof error === "string" && error.trim()) return new ApiError(response.status, error);
  } catch {
    // Not from Sowuu, for example a proxy's error page.
  }
  return new ApiError(
    response.status,
    `${server} answered ${response.status}. Try again shortly, or check the server.`,
  );
}
