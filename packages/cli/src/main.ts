import { writeSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { createConfig, defaultHome, readConfig, VERSION } from "@sowuu/core";
import { defaultRoot } from "@sowuu/core/config";
import type { InstallPlan } from "@sowuu/core/extensions/manager";
import type { Client } from "@sowuu/core/ipc";
import { Command } from "commander";
import { runDaemon } from "./daemon.ts";
import { connect, isRunning, logFile, startDaemon, stopDaemon } from "./launch.ts";
import { describeTypes, runMcp } from "./mcp.ts";
import { serverCommand } from "./server.ts";
import { checkServiceProgram, installService, uninstallService } from "./service.ts";

const home = defaultHome();
const program = new Command("sowuu")
  .description("Personal context for any AI agent: local files, synced across your devices")
  .version(VERSION)
  .option("--json", "print JSON")
  .configureHelp({ showGlobalOptions: true });

/**
 * Other users of a computer can see the arguments of its programs, so an invitation can also come from
 * the standard input.
 */
async function askForInvitation(): Promise<string> {
  const input = createInterface({ input: process.stdin });
  if (process.stdin.isTTY) process.stderr.write("Invitation: ");
  try {
    for await (const line of input) if (line.trim()) return line.trim();
  } finally {
    input.close();
  }
  throw new Error("Pass an invitation, or both --server and --recovery");
}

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

/** `name=value` arguments. Values stay text; the core converts them to the declared type. */
function pairs(args: string[]): Record<string, string> {
  return Object.fromEntries(
    args.map((arg) => {
      const at = arg.indexOf("=");
      if (at < 1) throw new Error(`Write input as name=value, not "${arg}"`);
      return [arg.slice(0, at), arg.slice(at + 1)];
    }),
  );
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
    .option("--root <directory>", "where the context files live", defaultRoot())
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
        if (s.savedEdits) lines.push(`Edits that were moved aside: ${s.savedEdits}`);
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

// Actions and extensions

program
  .command("types")
  .description("List what can be created and done, with inputs")
  .action(
    withClient(async (client) => {
      const types = await client.types({ complete: true });
      print(types, () => describeTypes(types));
    }),
  );

program
  .command("act <target> <action> [input...]")
  .description("Run an action, such as `act sowuu://personal/todo/k3f9x2 claim`")
  .addHelpText("after", "\nInput is given as name=value. `create` takes a type, such as `todo`.")
  .action(
    withClient(async (client, target: string, action: string, input: string[]) => {
      const result = await client.act({ target, action, input: pairs(input), actor: actor() });
      print(result, () =>
        [
          result.uri,
          result.message ?? "",
          result.tentative ? "Offline: another device may have been first." : "",
        ]
          .filter(Boolean)
          .join("\n"),
      );
    }),
  );

const ext = program.command("ext").description("Manage extensions");
ext
  .command("ls")
  .description("List extensions")
  .action(
    withClient(async (client) => {
      const list = await client.listExtensions();
      print(list, () =>
        list
          .map(
            (e) =>
              `${e.id}  ${e.version}  ${e.state}  ${e.source}${e.error ? `\n    ${e.error}` : ""}`,
          )
          .join("\n"),
      );
    }),
  );

async function installPlan(client: Client, plan: InstallPlan, yes?: boolean): Promise<void> {
  const permissions = Object.entries(plan.permissions).map(([k, v]) => `  ${k}: ${v?.join(", ")}`);
  const about = [
    `${plan.title}  ${plan.name} ${plan.version}${plan.commit ? ` (${plan.commit.slice(0, 10)})` : ""}`,
    plan.description,
    plan.installed ? `Installed now: ${plan.installed}` : "",
    `Writes to: ${plan.owns.join(", ") || "nothing"}`,
    ...(permissions.length > 0 ? ["Says it uses:", ...permissions] : []),
    "It runs with all of your user's rights, here and on your other devices. Install it only if you trust its author.",
  ];
  console.error(about.filter(Boolean).join("\n"));
  if (!yes) {
    const readline = createInterface({ input: process.stdin, output: process.stderr });
    const answer = await readline.question("Install? [y/N] ");
    readline.close();
    if (!/^y(es)?$/i.test(answer.trim())) {
      await client.cancelExtension({ token: plan.token });
      return;
    }
  }
  const installed = await client.installExtension({ token: plan.token });
  if (installed.state === "failed") throw new Error(installed.error ?? "It did not start");
  print(installed, () => `Installed ${installed.id} ${installed.version}`);
}

ext
  .command("add <source>")
  .description("Install from npm, Git or a directory")
  .addHelpText(
    "after",
    `
Sources:
  @me/sowuu-crm@^1.2                                  npm, with the registries in your .npmrc
  git:git@example.com:me/ext.git:packages/crm#v1.0    Git, optionally a directory and a version
  ./my-extension                                      a directory, on this device only`,
  )
  .option("-y, --yes", "do not ask")
  .action(
    withClient(async (client, source: string, { yes }: { yes?: boolean }) => {
      const absolute = /^\.{0,2}[\\/]/.test(source) ? resolve(source) : source;
      await installPlan(client, await client.inspectExtension({ source: absolute }), yes);
    }),
  );
ext
  .command("update <id>")
  .description("Install the newest version the source allows")
  .option("-y, --yes", "do not ask")
  .action(
    withClient(async (client, id: string, { yes }: { yes?: boolean }) => {
      const plan = await client.findExtensionUpdate({ id });
      if (plan) await installPlan(client, plan, yes);
      else print(null, () => "Already up to date");
    }),
  );
ext
  .command("rm <id>")
  .description("Remove an extension. What it collected stays")
  .action(withClient(async (client, id: string) => client.removeExtension({ id })));
for (const [name, enabled] of [
  ["enable", true],
  ["disable", false],
] as const) {
  ext
    .command(`${name} <id>`)
    .description(`${enabled ? "Turn on" : "Turn off"} on all devices`)
    .action(withClient(async (client, id: string) => client.enableExtension({ id, enabled })));
}
ext
  .command("process-here <id>")
  .description("Let this device do the extension's background work instead of another one")
  .action(withClient(async (client, id: string) => client.processHere({ id })));
ext
  .command("reload <id>")
  .description("Compile and start again, for development")
  .action(withClient(async (client, id: string) => client.reloadExtension({ id })));
ext
  .command("secret <id> <name>")
  .description("Store a credential on this device. Reads the value from standard input")
  .option("--remove")
  .action(
    withClient(async (client, extension: string, name: string, flags: { remove?: boolean }) => {
      let value = "";
      if (!flags.remove) for await (const chunk of process.stdin) value += String(chunk);
      await client.setSecret({ extension, name, value: flags.remove ? null : value.trim() });
    }),
  );

const sub = program.command("sub").description("Manage what is pulled from other services");
sub
  .command("sources")
  .description("List what extensions can pull")
  .action(
    withClient(async (client) => {
      const sources = await client.sources({ complete: true });
      print(sources, () =>
        sources
          .map((s) => {
            const names = Object.entries(s.params ?? {}).map(
              ([n, f]) => `${n}${f.required ? "*" : ""}`,
            );
            return `${s.extension}/${s.id}  ${names.join(", ")}\n    ${s.description ?? s.title}`;
          })
          .join("\n"),
      );
    }),
  );
sub
  .command("add <source> [params...]")
  .description("Subscribe, for example `sub add agent-sessions/codex`")
  .option("--every <seconds>", "how often to check")
  .action(
    withClient(async (client, name: string, params: string[], flags: { every?: string }) => {
      const [extension = "", source = ""] = name.split("/");
      const created = await client.subscribe({
        extension,
        source,
        params: pairs(params),
        interval: flags.every ? Number(flags.every) : undefined,
      });
      print(created, () => `Subscribed: ${created.id}`);
    }),
  );
sub
  .command("ls")
  .description("List subscriptions")
  .action(
    withClient(async (client) => {
      const list = await client.listSubscriptions();
      print(list, () =>
        list
          .map((s) => {
            const where = s.here ? "" : "  (another device)";
            const when = s.state.lastRun ? `checked ${ago(s.state.lastRun)}` : "not checked yet";
            const status = s.enabled ? (s.state.running ? "running" : when) : "paused";
            const error = s.state.error ? `\n    ${s.state.error}` : "";
            return `${s.id}  ${s.extension}/${s.source}  ${JSON.stringify(s.params)}  ${status}${where}${error}`;
          })
          .join("\n"),
      );
    }),
  );
sub
  .command("run <id>")
  .description("Check now")
  .action(
    withClient(async (client, id: string) => {
      const state = await client.runSubscription({ id });
      print(state, () => `${state.stored} stored so far`);
    }),
  );
sub
  .command("set <id>")
  .description("Change a subscription")
  .option("--every <seconds>")
  .option("--pause")
  .option("--resume")
  .option("--here", "pull on this device from now on")
  .action(
    withClient(
      async (
        client,
        id: string,
        flags: { every?: string; pause?: boolean; resume?: boolean; here?: boolean },
      ) => {
        await client.updateSubscription({
          id,
          ...(flags.every && { interval: Number(flags.every) }),
          ...(flags.pause && { enabled: false }),
          ...(flags.resume && { enabled: true }),
          ...(flags.here && { device: "here" as const }),
        });
      },
    ),
  );
sub
  .command("rm <id>")
  .description("Unsubscribe. What was already pulled stays")
  .action(withClient(async (client, id: string) => client.unsubscribe({ id })));

// Sync

program.addCommand(serverCommand);

program
  .command("connect <server>")
  .description("Start syncing this device's context through a server")
  .requiredOption("--token <token>", "access token from the server data directory")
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
    .description(
      "Connect this device to an existing space. Asks for the invitation when it is not given",
    )
    .option("--server <url>", "with --recovery")
    .option("--recovery <code>", "use the recovery code instead of an invitation"),
).action(
  async (
    argument: string | undefined,
    flags: SetupFlags & { server?: string; recovery?: string },
  ) => {
    if (Boolean(flags.server) !== Boolean(flags.recovery)) {
      throw new Error("Pass an invitation, or both --server and --recovery");
    }
    const invite = flags.recovery ? argument : (argument ?? (await askForInvitation()));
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
  .option("--home <directory>", "Sowuu data directory", home)
  .action((flags: { home: string }) => runDaemon(resolve(flags.home)));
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
  checkServiceProgram();
  createConfig(home, flags);
  await stopDaemon(home);
  const message = await installService(home);
  print({ message }, () => message);
});
service.command("uninstall").action(() => {
  const message = uninstallService(home);
  print({ message }, () => message);
});

const KEEPS_RUNNING = new Set(["sowuu mcp", "sowuu server", "daemon run"]);
program.hook("postAction", (_, command) => {
  if (!KEEPS_RUNNING.has(`${command.parent?.name()} ${command.name()}`)) process.exit(0);
});

// Explicit, because inside the desktop app the runtime is Electron and the library would guess wrong.
program.parseAsync(process.argv.slice(2), { from: "user" }).catch((error: unknown) => {
  console.error((error as Error).message);
  process.exit(1);
});
