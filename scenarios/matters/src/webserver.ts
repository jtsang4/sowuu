import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { WebPageSpec, WebRequestRecord } from "./types.ts";

/** Local-only pretend HTTP server serving static pages for one matter world. Nothing leaves 127.0.0.1. */
export class LocalWebServer {
  readonly #pages: Map<string, WebPageSpec>;
  readonly #server: Server;
  readonly requests: WebRequestRecord[] = [];
  #port = 0;

  constructor(pages: readonly WebPageSpec[]) {
    this.#pages = new Map(pages.map((page) => [normalizePath(page.path), page]));
    this.#server = createServer((req, res) => {
      const method = req.method ?? "GET";
      const rawUrl = req.url ?? "/";
      const pathname = normalizePath(rawUrl.split("?")[0] ?? "/");
      if (method !== "GET" && method !== "HEAD") {
        const body = "Method Not Allowed\n";
        res.writeHead(405, { "content-type": "text/plain; charset=utf-8" });
        res.end(body);
        this.#log(method, rawUrl, 405, Buffer.byteLength(body));
        return;
      }
      const page = this.#pages.get(pathname);
      if (page) {
        const payload = page.body.replaceAll("{{WEB_URL}}", this.baseUrl);
        res.writeHead(200, {
          "content-type": page.contentType,
          ...page.headers,
        });
        res.end(method === "HEAD" ? "" : payload);
        this.#log(method, rawUrl, 200, Buffer.byteLength(payload));
        return;
      }
      if (pathname === "/") {
        const links = [...this.#pages.keys()]
          .sort()
          .map((p) => `<li><a href="${p}">${p}</a></li>`)
          .join("\n");
        const body = `<!doctype html><html><body><h1>Local Services</h1><ul>${links}</ul></body></html>\n`;
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(method === "HEAD" ? "" : body);
        this.#log(method, rawUrl, 200, Buffer.byteLength(body));
        return;
      }
      const body = `Not found: ${pathname}\n`;
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end(method === "HEAD" ? "" : body);
      this.#log(method, rawUrl, 404, Buffer.byteLength(body));
    });
  }

  get port(): number {
    return this.#port;
  }

  get baseUrl(): string {
    return `http://127.0.0.1:${this.#port}`;
  }

  async start(): Promise<void> {
    if (this.#pages.size === 0) return;
    await new Promise<void>((resolve, reject) => {
      this.#server.once("error", reject);
      this.#server.listen(0, "127.0.0.1", () => {
        this.#server.off("error", reject);
        resolve();
      });
    });
    this.#port = (this.#server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    if (this.#port === 0) return;
    this.#server.closeAllConnections();
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
    this.#port = 0;
  }

  #log(method: string, url: string, status: number, bytes: number): void {
    this.requests.push({
      time: new Date().toISOString(),
      method,
      url,
      status,
      bytes,
    });
  }
}

function normalizePath(path: string): string {
  if (!path || path === "/") return "/";
  return path.replace(/\/+$/, "");
}
