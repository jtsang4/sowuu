import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vite-plus/test";

const previous = process.env.SOWUU_PREVIOUS_COMMAND;
const current = join(import.meta.dirname, "../dist/main.mjs");
const run = promisify(execFile);

function device(dir: string, name: string, command: string) {
  const root = join(dir, name, "context");
  const env = { ...process.env, SOWUU_HOME: join(dir, name, "home") };
  const cli = async (...args: string[]) => (await run(command, args, { env })).stdout.trim();
  return {
    root,
    cli,
    async join(invite: string) {
      const child = run(command, ["join", "--root", root, "--name", name], { env });
      child.child.stdin!.end(invite);
      await child;
    },
    write(file: string, text: string) {
      fs.mkdirSync(dirname(join(root, file)), { recursive: true });
      fs.writeFileSync(join(root, file), text);
    },
    files() {
      const files = fs.readdirSync(join(root, "personal"), {
        recursive: true,
        withFileTypes: true,
      });
      return Object.fromEntries(
        files
          .filter((f) => f.isFile() && f.name !== "LIST.md")
          .map((f) => {
            const path = join(f.parentPath, f.name);
            return [path.slice(root.length + 1), fs.readFileSync(path, "utf8")];
          }),
      );
    },
  };
}

test.runIf(previous)("both releases sync through either server", { timeout: 120_000 }, async () => {
  for (const command of [previous!, current]) {
    const dir = fs.mkdtempSync(join(tmpdir(), "sowuu-versions-"));
    const data = join(dir, "server");
    const server = spawn(command, ["server", "--data", data, "--port", "0"], {
      env: { ...process.env, SOWUU_HOME: data, SOWUU_S3_URL: "" },
      stdio: ["ignore", "pipe", "inherit"],
    });
    const closed = once(server, "close");
    const older = device(dir, "older", previous!);
    const newer = device(dir, "newer", current);
    try {
      let output = "";
      for await (const chunk of server.stdout) {
        output += String(chunk);
        if (output.includes("\n")) break;
      }
      const url = output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
      if (!url) throw new Error("The server did not start");
      const token = fs.readFileSync(join(data, "access-token"), "utf8").trim();
      const [first, second] = command === current ? [newer, older] : [older, newer];
      await first.cli("init", "--root", first.root, "--name", "first");
      await first.cli("connect", url, "--token", token);
      await second.join(await first.cli("invite"));
      const note = "personal/note/plan/index.md";
      const other = "personal/note/other/index.md";
      newer.write(note, "one\n");
      newer.write(other, "keep\n");
      await newer.cli("sync");
      await older.cli("sync");
      expect(older.files()[note]).toBe("one\n");
      older.write(note, "two\n");
      await older.cli("sync");
      await newer.cli("sync");
      expect(newer.files()[note]).toBe("two\n");

      await older.cli("daemon", "stop");
      older.write(note, "old device\n");
      newer.write(note, "new device\n");
      await newer.cli("sync");
      await older.cli("sync");
      await newer.cli("sync");
      expect(older.files()).toEqual(newer.files());
      expect(Object.values(older.files()).sort()).toEqual([
        "keep\n",
        "new device\n",
        "old device\n",
      ]);

      fs.rmSync(dirname(join(older.root, other)), { recursive: true });
      await older.cli("sync");
      await newer.cli("sync");
      expect(older.files()).toEqual(newer.files());
      expect(Object.values(newer.files()).sort()).toEqual(["new device\n", "old device\n"]);
      if (command === current) {
        const info = await fetch(`${url}/v1`);
        expect(await info.json()).toMatchObject({ service: "sowuu", protocol: 1, minProtocol: 1 });
      }
    } finally {
      try {
        await Promise.all([older, newer].map((d) => d.cli("daemon", "stop")));
      } finally {
        server.kill();
        await closed;
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
      }
    }
  }
});
