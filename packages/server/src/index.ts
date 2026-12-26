import { serve } from "@hono/node-server";
import type { ServerType } from "@hono/node-server";
import type { SyncServer } from "./server.ts";

export { SyncServer } from "./server.ts";
export { DiskStorage, S3Storage } from "./storage.ts";
export type { BlobStorage, S3Options } from "./storage.ts";

export function listen(
  server: SyncServer,
  options: { port: number; hostname: string },
): Promise<{ port: number; close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const http: ServerType = serve(
      {
        fetch: server.app.fetch,
        serverOptions: { headersTimeout: 30_000, requestTimeout: 120_000 },
        ...options,
      },
      ({ port }) => {
        http.setTimeout(150_000);
        const timer = setInterval(() => {
          server
            .collectGarbage()
            .catch((error: unknown) => console.error("Could not clean up server storage", error));
        }, 3600_000);
        resolve({
          port,
          close: () =>
            new Promise((done) => {
              clearInterval(timer);
              http.close(() => {
                server.close();
                done();
              });
              if ("closeAllConnections" in http) http.closeAllConnections();
            }),
        });
      },
    );
    http.on("error", reject);
  });
}
