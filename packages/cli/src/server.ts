import { homedir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";

export const serverCommand = new Command("server")
  .description("Run a sync server. It stores only encrypted content")
  .option(
    "--data <directory>",
    "",
    process.env.SOWUU_SERVER_DATA ?? join(homedir(), ".sowuu-server"),
  )
  .option("--port <port>", "", process.env.PORT ?? "7411")
  .option("--host <address>", "", "127.0.0.1")
  .option("--no-print-token", "show only the access token file path")
  .action((flags: ServerFlags) => runServer(flags));

interface ServerFlags {
  printToken: boolean;
  data: string;
  port: string;
  host: string;
}

/** Runs the sync server. Object storage is configured through the environment, like other secrets. */
async function runServer({ data, port, host, printToken }: ServerFlags): Promise<void> {
  const { DiskStorage, listen, S3Storage, SyncServer } = await import("@sowuu/server");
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
  console.log(`Content: ${url ? "S3" : join(data, "blobs")}`);
  if (printToken) console.log(`Access token for creating a space: ${server.accessToken}`);
  else console.log(`Access token file: ${join(data, "access-token")}`);
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => void running.close().then(() => process.exit(0)));
  }
}
