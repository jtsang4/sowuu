import { join } from "node:path";
import { DiskStorage, listen, S3Storage, SyncServer } from "@sowuu/server";

export interface ServerFlags {
  data: string;
  port: string;
  host: string;
}

/** Runs the sync server. Object storage is configured through the environment, like other secrets. */
export async function runServer({ data, port, host }: ServerFlags): Promise<void> {
  const env = process.env;
  const url = env.SOWUU_S3_URL;
  if (url && !(env.SOWUU_S3_ACCESS_KEY_ID && env.SOWUU_S3_SECRET_ACCESS_KEY)) {
    throw new Error("Set SOWUU_S3_ACCESS_KEY_ID and SOWUU_S3_SECRET_ACCESS_KEY as well");
  }
  const storage = url
    ? new S3Storage({
        url,
        accessKeyId: env.SOWUU_S3_ACCESS_KEY_ID as string,
        secretAccessKey: env.SOWUU_S3_SECRET_ACCESS_KEY as string,
        region: env.SOWUU_S3_REGION,
        prefix: env.SOWUU_S3_PREFIX,
      })
    : new DiskStorage(join(data, "blobs"));
  const server = new SyncServer({ dataDir: data, storage });
  const running = await listen(server, { port: Number(port), hostname: host });
  console.log(`Sowuu server on http://${host}:${running.port}`);
  console.log(`Content: ${url ?? join(data, "blobs")}`);
  console.log(`Access token for creating a space: ${server.accessToken}`);
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => void running.close().then(() => process.exit(0)));
  }
}
