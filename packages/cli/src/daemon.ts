import { existsSync, readFileSync } from "node:fs";
import { setGlobalProxyFromEnv } from "node:http";
import type { Server } from "node:http";
import { delimiter } from "node:path";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { Core, defaultHome, stopCompiler } from "@sowuu/core";
import { serve } from "@sowuu/core/ipc";
import { isDiskFull } from "@sowuu/core/messages";
import { loginShellEnv, userEnvironment } from "@sowuu/core/shell";
import { exposeCommand } from "./launch.ts";

/** The long-running process: the only one that touches the store. */
export async function runDaemon(home = defaultHome()): Promise<void> {
  for (const ev of ["uncaughtException", "unhandledRejection"] as const) {
    process.on(ev, (error: unknown) => {
      if (!isDiskFull(error)) throw error;
    });
  }
  // A terminal may have chosen a different account for just this command. A service can
  // have TERM too, so only the command that started us can tell us to use its environment.
  const terminal = process.env.SOWUU_FROM_TERMINAL === "1";
  delete process.env.SOWUU_FROM_TERMINAL;
  Object.assign(process.env, userEnvironment(), { SOWUU_HOME: home });
  const core = new Core(home);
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
    void core
      .stop()
      .catch((error) => {
        console.error("Error while stopping Sowuu:", error);
      })
      .then(() => stopCompiler().catch(() => {}))
      .finally(() => process.exit(0));
  };
  process.on("SIGINT", stop).on("SIGTERM", stop);
  const server = await serve(core, stop, async () => {
    // On Windows, everything gets the user's variables from the system.
    if (!terminal && process.platform !== "win32") {
      const login = await loginShellEnv();
      if (login) adopt(login);
      else core.loginShellFailed = true;
    }
    exposeCommand();
  });
  if (process.env.SOWUU_DEV === "1") stopWhenIdle(server, home, stop);
  await core.start();
  if (!stopping) console.log(`${new Date().toISOString()} Sowuu is running for ${core.store.root}`);
}

/** From here on, this process and all that it starts have the variables of a new terminal. */
function adopt(login: NodeJS.ProcessEnv): void {
  // A profile cannot move a running daemon into a different home or a trial space.
  for (const key of ["SOWUU_HOME", "SOWUU_DEV", "SOWUU_START_PAUSED", "SOWUU_FROM_TERMINAL"]) {
    delete login[key];
  }
  // The profile of Debian sets PATH anew, without what the service or the container added to it.
  const dirs = [login.PATH, process.env.PATH].flatMap((path) => path?.split(delimiter) ?? []);
  Object.assign(process.env, login, { PATH: [...new Set(dirs)].filter(Boolean).join(delimiter) });
  // Node.js reads these only when it starts. Without them, a private server may be out of reach.
  if (process.env.NODE_USE_ENV_PROXY === "1") setGlobalProxyFromEnv();
  const file = process.env.NODE_EXTRA_CA_CERTS;
  if (!file) return;
  try {
    setDefaultCACertificates([...getCACertificates(), readFileSync(file, "utf8")]);
  } catch (error) {
    console.error("Could not use NODE_EXTRA_CA_CERTS:", (error as Error).message);
  }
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
