import { Core, defaultHome } from "@sowuu/core";
import { serve } from "@sowuu/core/ipc";

/** The long-running process: the only one that touches the store. */
export async function runDaemon(home = defaultHome()): Promise<void> {
  const core = new Core(home);
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    setTimeout(() => process.exit(1), 10_000).unref();
    void core.stop().then(() => process.exit(0));
  };
  process.on("SIGINT", stop).on("SIGTERM", stop);
  await serve(core, stop);
  await core.start();
  console.log(`${new Date().toISOString()} Sowuu is running for ${core.store.root}`);
}
