import { writeSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createConfig, defaultHome, readConfig, VERSION } from "@sowuu/core";
import type { Client } from "@sowuu/core/ipc";
import { Command } from "commander";
import { runDaemon } from "./daemon.ts";
import { connect, isRunning, logFile, startDaemon, stopDaemon } from "./launch.ts";
import { runMcp } from "./mcp.ts";
import { runServer } from "./server.ts";
import type { ServerFlags } from "./server.ts";
import { installService, uninstallService } from "./service.ts";

const home = defaultHome();
const program = new Command("sowuu")
  .description("Personal context for any AI agent: local files, synced across your devices")
  .version(VERSION)
  .option("--json", "print JSON")
  .configureHelp({ showGlobalOptions: true });

/** Lets history tell which agent made a change, as far as the environment reveals it. */
function actor(): string {
  const { env } = process;
  if (env.SOWUU_ACTOR) return env.SOWUU_ACTOR;
  if (env.CLAUDECODE) return "claude-code";
  return Object.keys(env).some((key) => key.startsWith("CODEX_")) ? "codex" : "cli";
}

function print(data: unknown, human: () => string): void {
  const output = program.opts<{ json?: boolean }>().json
    ? JSON.stringify(data, null, 2)
    : human().trimEnd();
  if (output) writeAll(`${output}\n`);
}

/** `process.exit` right after `console.log` can cut off long output in a pipe. */
function writeAll(text: string): void {
  let data = Buffer.from(text);
  while (data.length > 0) {
    try {
      data = data.subarray(writeSync(1, data));
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === "EPIPE") return;
      if (code !== "EAGAIN") throw error;
    }
  }
}

const withClient =
  <A extends unknown[]>(run: (client: Client, ...args: A) => Promise<void>) =>
  async (...args: A) =>
    run(await connect(home), ...args);

const ago = (time: number) => {
  const minutes = Math.round((Date.now() - time) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  return minutes < 2880
    ? `${Math.round(minutes / 60)} h ago`
    : `${Math.round(minutes / 1440)} days ago`;
};

const setupOptions = (command: Command) =>
  command
    .option("--root <directory>", "where the context files live", join(homedir(), "Context"))
    .option("--name <name>", "name of this device");
type SetupFlags = { root: string; name?: string };

setupOptions(program.command("init").description("Set up this device")).action(
  async (flags: SetupFlags) => {
    const existed = readConfig(home) !== null;
    const config = createConfig(home, flags);
    await connect(home);
    print(config, () =>
      existed
        ? `Already set up. Context directory: ${config.root}`
        : `Context directory: ${config.root}\nThis device: ${config.device.name}`,
    );
  },
);

program
  .command("status")
  .description("Show what is synced and what needs attention")
  .action(
    withClient(async (client) => {
      const s = await client.status();
      print(s, () => {
        const lines = [`${s.root}  ${s.resources} resources  (${s.device.name}, ${s.version})`];
        if (s.version !== VERSION) lines.push("Updated. Apply it with `sowuu daemon restart`.");
        for (const space of s.spaces) {
          const detail =
            space.error ?? (space.lastSync ? `synced ${ago(space.lastSync)}` : "starting");
          const unsent = space.unsent > 0 ? `, ${space.unsent} waiting to upload` : "";
          lines.push(`${space.name}: ${space.state}, ${detail}${unsent}  ${space.server}`);
          for (const r of space.rejected) lines.push(`  refused ${r.resource}: ${r.message}`);
        }
        if (s.spaces.length === 0)
          lines.push("Only on this device. See `sowuu connect` and `sowuu join`.");
        if (s.paused?.reason === "root-missing") lines.push(`PAUSED: ${s.root} is not available.`);
        if (s.paused?.reason === "many-deletions") {
          lines.push(
            `PAUSED: ${s.paused.count} resources disappeared, for example ${s.paused.sample[0]}.`,
            "  Undo with `sowuu undelete`, or record the deletion with `sowuu scan --confirm-deletions`.",
          );
        }
        for (const r of s.conflicts) lines.push(`Conflict: ${r.uri}  ${r.title}`);
        for (const p of s.problems) lines.push(`Problem: ${p.path}: ${p.message}`);
        for (const n of s.notices.slice(0, 10)) {
          lines.push(`${ago(n.time)}: ${n.path ? `sowuu://${n.path}: ` : ""}${n.message}`);
        }
        return lines.join("\n");
      });
    }),
  );

program
  .command("ls [prefix]")
  .description("List resources, newest first. Without a prefix, list the types")
  .option("-n, --limit <count>", "", "50")
  .action(
    withClient(async (client, prefix: string | undefined, { limit }: { limit: string }) => {
      if (!prefix) {
        const groups = await client.groups();
        print(groups, () =>
          groups.map((g) => `${String(g.count).padStart(6)}  ${g.path}`).join("\n"),
        );
        return;
      }
      const list = await client.list({
        prefix: prefix.replace(/^sowuu:\/\//, "").replace(/\/$/, ""),
        limit: Number(limit),
      });
      print(list, () => list.map((r) => `${r.uri}  ${r.title}`).join("\n"));
    }),
  );

program
  .command("search <words...>")
  .description("Find resources that contain every word")
  .option("--in <prefix>", "only this type or address")
  .option("-n, --limit <count>", "", "20")
  .action(
    withClient(async (client, words: string[], flags: { in?: string; limit: string }) => {
      const found = await client.search({
        query: words.join(" "),
        prefix: flags.in,
        limit: Number(flags.limit),
      });
      print(found, () => found.map((r) => `${r.uri}  ${r.title}\n    ${r.snippet}`).join("\n"));
    }),
  );

program
  .command("read <address>")
  .description("Print a resource")
  .action(
    withClient(async (client, uri: string) => {
      const r = await client.read({ uri });
      if (!r) throw new Error(`No resource at ${uri}`);
      print(r, () => {
        const files = r.files.filter((f) => f.path !== "index.md");
        const meta = Object.entries(r.meta).map(
          ([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`,
        );
        return [
          `# ${r.title}`,
          r.dir,
          ...meta,
          ...files.map((f) => `file: ${f.path} (${f.size} bytes)`),
          ...r.backlinks.map((b) => `referred to by: ${b.uri} ${b.title}`),
          ...r.conflicts.map((c) => `CONFLICT with ${c.device}: ${c.dir}`),
          "",
          r.body,
        ].join("\n");
      });
    }),
  );

program
  .command("history <address>")
  .description("List the versions of a resource")
  .action(
    withClient(async (client, uri: string) => {
      const history = await client.history({ uri });
      print(history, () =>
        history
          .map((r) => {
            const what = r.deleted ? "deleted" : `${r.files.length} files`;
            return `${r.id}  ${new Date(r.time).toLocaleString()}  ${what}  ${r.actor ?? ""}`.trimEnd();
          })
          .join("\n"),
      );
    }),
  );

program
  .command("restore <address> <version>")
  .description("Make an earlier version current again")
  .action(
    withClient(async (client, uri: string, revision: string) => {
      await client.restore({ uri, revision, actor: actor() });
    }),
  );

program
  .command("resolve <address>")
  .description("Settle a conflict without editing files")
  .requiredOption(
    "--use <version>",
    "`current` keeps the files in place, `copy` takes the other version",
  )
  .action(
    withClient(async (client, uri: string, { use }: { use: string }) => {
      if (use !== "current" && use !== "copy") throw new Error("Use `current` or `copy`");
      const resource = await client.read({ uri });
      const conflict = resource?.conflicts[0];
      if (!conflict) throw new Error("This resource has no conflict");
      await client.resolve({ uri, conflict: conflict.id, use, actor: actor() });
    }),
  );

program
  .command("fetch <address>")
  .description("Download attachments this device skipped")
  .action(withClient(async (client, uri: string) => client.fetch({ uri })));

program
  .command("scan")
  .description("Look for changed files now")
  .option("--confirm-deletions", "record that many resources were deleted on purpose")
  .action(withClient(async (client, flags: { confirmDeletions?: boolean }) => client.scan(flags)));

program
  .command("undelete")
  .description("Put back files that went missing while deletions were paused")
  .action(withClient(async (client) => client.restoreMissing()));

// Sync

program
  .command("server")
  .description("Run a sync server. It stores only encrypted content")
  .option(
    "--data <directory>",
    "",
    process.env.SOWUU_SERVER_DATA ?? join(homedir(), ".sowuu-server"),
  )
  .option("--port <port>", "", process.env.PORT ?? "7411")
  .option("--host <address>", "", "127.0.0.1")
  .action((flags: ServerFlags) => runServer(flags));

program
  .command("connect <server>")
  .description("Start syncing this device's context through a server")
  .requiredOption("--token <token>", "access token printed by `sowuu server`")
  .action(
    withClient(async (client, server: string, { token }: { token: string }) => {
      const result = await client.connect({ server, token });
      print(result, () =>
        [
          "Connected.",
          `Recovery code: ${result.recoveryCode}`,
          "Keep it somewhere safe. It is not shown again, and without it nobody can read your",
          "context if you lose all your devices.",
          "Add another device: run `sowuu invite` here and `sowuu join` there.",
        ].join("\n"),
      );
    }),
  );

setupOptions(
  program
    .command("join [invitation]")
    .description("Connect this device to an existing space")
    .option("--server <url>", "with --recovery")
    .option("--recovery <code>", "use the recovery code instead of an invitation"),
).action(
  async (
    invite: string | undefined,
    flags: SetupFlags & { server?: string; recovery?: string },
  ) => {
    if (!invite && !(flags.server && flags.recovery)) {
      throw new Error("Pass an invitation, or both --server and --recovery");
    }
    createConfig(home, flags);
    const client = await connect(home);
    const joined = await client.join(
      invite ? { invite } : { server: flags.server!, recoveryCode: flags.recovery! },
    );
    await client.sync();
    const { root, resources } = await client.status();
    print(joined, () => `Joined "${joined.space}". ${resources} resources in ${root}`);
  },
);

program
  .command("invite")
  .description("Create a text that lets one more device join within 10 minutes")
  .action(
    withClient(async (client) => {
      const invite = await client.invite();
      print({ invite }, () => invite);
    }),
  );

program
  .command("devices")
  .description("List the devices of this space")
  .option("--remove <id>", "stop a device from syncing. Content it already has stays there")
  .action(
    withClient(async (client, { remove }: { remove?: string }) => {
      if (remove) {
        await client.revoke({ device: remove });
        return;
      }
      const devices = await client.devices();
      print(devices, () =>
        devices
          .map((d) => `${d.id}  ${d.name}  ${d.revoked ? "removed" : `seen ${ago(d.lastSeen)}`}`)
          .join("\n"),
      );
    }),
  );

program
  .command("recovery-code")
  .description("Replace the recovery code")
  .action(
    withClient(async (client) => {
      const code = await client.renewRecoveryCode();
      print({ code }, () => `${code}\nThe previous code no longer works.`);
    }),
  );

program
  .command("sync")
  .description("Sync now and wait for the result")
  .action(withClient(async (client) => client.sync()));

program
  .command("disconnect")
  .description("Stop syncing on this device. Files stay")
  .action(withClient(async (client) => client.disconnect()));

program
  .command("config")
  .description("Choose what this device keeps and sends")
  .option("--exclude <prefixes>", "comma-separated types to leave off this device")
  .option(
    "--max-file-size <bytes>",
    "list larger attachments without downloading them. 0 removes it",
  )
  .option("--mode <mode>", "`full`, `receive` (never upload) or `mirror` (also undo local edits)")
  .action(
    withClient(async (client, flags: { exclude?: string; maxFileSize?: string; mode?: string }) => {
      const { policy } = await client.status();
      if (flags.exclude !== undefined) policy.exclude = flags.exclude.split(",").filter(Boolean);
      if (flags.maxFileSize !== undefined) {
        policy.maxFileSize = Number(flags.maxFileSize) || undefined;
      }
      if (flags.mode && !["full", "receive", "mirror"].includes(flags.mode)) {
        throw new Error("The mode is `full`, `receive` or `mirror`");
      }
      if (flags.mode) policy.mirror = flags.mode === "mirror";
      const receiveOnly = flags.mode ? flags.mode !== "full" : undefined;
      await client.configure({ policy, receiveOnly });
      const status = await client.status();
      const result = { policy: status.policy, receiveOnly: status.receiveOnly };
      print(result, () => JSON.stringify(result, null, 2));
    }),
  );

// Running

program
  .command("mcp")
  .description("Serve MCP on standard input and output, for agents")
  .action(withClient((client) => runMcp(client)));

const daemon = program.command("daemon").description("Control the background process");
daemon
  .command("run")
  .description("Run in the foreground")
  .action(() => runDaemon(home));
daemon.command("start").action(async () => {
  if (!(await isRunning(home))) await startDaemon(home);
});
daemon.command("stop").action(async () => {
  await stopDaemon(home);
});
daemon.command("restart").action(async () => {
  await stopDaemon(home);
  await startDaemon(home);
});
daemon
  .command("logs")
  .description("Print where the log is")
  .action(() => print(logFile(home), () => logFile(home)));

const service = program.command("service").description("Start Sowuu with the system");
setupOptions(service.command("install")).action(async (flags: SetupFlags) => {
  createConfig(home, flags);
  await stopDaemon(home);
  print(null, () => installService(home));
});
service.command("uninstall").action(() => print(null, () => uninstallService(home)));

const KEEPS_RUNNING = new Set(["mcp", "server", "run"]);
program.hook("postAction", (_, command) => {
  if (!KEEPS_RUNNING.has(command.name())) process.exit(0);
});

program.parseAsync().catch((error: unknown) => {
  console.error((error as Error).message);
  process.exit(1);
});
