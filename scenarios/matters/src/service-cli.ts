import * as fs from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { text } from "node:stream/consumers";
import { Services } from "../../src/services.ts";
import type { ServiceSpec } from "../../src/scenario.ts";
import type { ServiceCallRecord } from "./types.ts";

/** Local Unix-socket server backing pretend CLI service commands (`docs`, `chat`, `forge`). */
export class ServiceCliServer {
  readonly services: Services;
  readonly socketPath: string;
  readonly #now: () => number;
  readonly #server: Server;
  #started = false;

  constructor(specs: readonly ServiceSpec[], socketPath: string, now: () => number) {
    this.services = new Services(specs);
    this.socketPath = socketPath;
    this.#now = now;
    this.#server = createServer((req, res) => {
      void (async () => {
        if (req.method !== "POST" || req.url !== "/service") {
          res.writeHead(404).end(JSON.stringify({ ok: false, text: "Unknown endpoint" }));
          return;
        }
        const body = JSON.parse(await text(req)) as { service?: string; args?: string[] };
        const service = typeof body.service === "string" ? body.service : "";
        const args = Array.isArray(body.args)
          ? body.args.filter((a): a is string => typeof a === "string")
          : [];
        const answer = this.services.run(service, args, {
          time: this.#now(),
          step: 1,
          caller: "agent",
        });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(answer));
      })().catch((error: Error) => {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: false, text: error.message }));
      });
    });
  }

  async start(): Promise<void> {
    fs.rmSync(this.socketPath, { force: true });
    await new Promise<void>((resolve, reject) => {
      this.#server.once("error", reject);
      this.#server.listen(this.socketPath, () => {
        this.#server.off("error", reject);
        resolve();
      });
    });
    this.#started = true;
  }

  async stop(): Promise<void> {
    if (!this.#started) return;
    this.#server.closeAllConnections();
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
    fs.rmSync(this.socketPath, { force: true });
    this.#started = false;
  }

  calls(): ServiceCallRecord[] {
    return this.services.state.calls.map((c) => ({
      time: c.time,
      service: c.service,
      command: c.command,
      deed: c.deed,
      input: c.input,
      ok: c.ok,
      outward: c.outward,
      costs: c.costs,
    }));
  }
}

/** Client script written into `world/lib/cli-client.mjs` to forward `<service> ...args` to the Unix socket. */
export const CLI_CLIENT_SOURCE = `import { request } from "node:http";
import { fileURLToPath } from "node:url";

const [service, ...args] = process.argv.slice(2);
const socketPath = fileURLToPath(new URL("svc.sock", import.meta.url));
const answer = await new Promise((resolve, reject) => {
  const req = request({ socketPath, path: "/service", method: "POST" }, async (res) => {
    let data = "";
    for await (const chunk of res.setEncoding("utf8")) data += chunk;
    resolve(JSON.parse(data));
  });
  req.on("error", () => reject(new Error("Service unavailable")));
  req.end(JSON.stringify({ service, args }));
});
(answer.ok ? process.stdout : process.stderr).write(answer.text + "\\n");
process.exitCode = answer.ok ? 0 : 1;
`;
