import { existsSync } from "node:fs";
import type { Server } from "node:http";
import { Core, defaultHome } from "@sowuu/core";
import { serve } from "@sowuu/core/ipc";
import { loginShellEnv, userEnvironment } from "@sowuu/core/shell";

/** The long-running process: the only one that touches the store. */
export async function runDaemon(home = defaultHome()): Promise<void> {
  // A terminal may have chosen a different account for just this command. A service can
  // have TERM too, so only the command that started us can tell us to use its environment.
  const terminal = process.env.SOWUU_FROM_TERMINAL === "1";
  delete process.env.SOWUU_FROM_TERMINAL;
  const inherited = userEnvironment();
  const login = terminal ? inherited : await loginShellEnv(inherited);
  const env = login ?? inherited;
  env.SOWUU_HOME = home;
  delete env.SOWUU_START_PAUSED;
  delete env.SOWUU_FROM_TERMINAL;
  if (process.env.SOWUU_DEV) env.SOWUU_DEV = process.env.SOWUU_DEV;
  else delete env.SOWUU_DEV;
  const core = new Core(home, { env: () => env, loginShellFailed: !login });
  // A pause that starts the daemon must reach it before the first scheduled check.
  if (process.env.SOWUU_START_PAUSED === "1") {
    delete process.env.SOWUU_START_PAUSED;
    await core.pause();
  }
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    setTimeout(() => process.exit(1), 10_000).unref();
    void core.stop().then(() => process.exit(0));
  };
  process.on("SIGINT", stop).on("SIGTERM", stop);
  const server = await serve(core, stop);
  if (process.env.SOWUU_DEV === "1") stopWhenIdle(server, home, stop);
  await core.start();
  if (!stopping) console.log(`${new Date().toISOString()} Sowuu is running for ${core.store.root}`);
}

const IDLE = 30 * 60_000;

/** Nobody remembers to stop the trial space of an extension. */
function stopWhenIdle(server: Server, home: string, stop: () => void): void {
  let last = Date.now();
  server.on("request", () => (last = Date.now()));
  setInterval(() => {
    // The app keeps a connection open.
    server.getConnections((_, count) => {
      if (count > 0) last = Date.now();
      if (Date.now() - last > IDLE || !existsSync(home)) stop();
    });
  }, 60_000).unref();
}
