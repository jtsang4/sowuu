import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { join } from "node:path";

/** An extension that needs a login of the device. Returns what `sowuu ext add` takes. */
export function writeMail(dir: string, zh: boolean) {
  const repo = join(dir, "mail");
  const login = join(dir, "mail-login");
  fs.mkdirSync(repo);
  fs.writeFileSync(login, "");
  const manifest = {
    title: zh ? "邮件" : "Mail",
    description: zh ? "收集加了星标的邮件。" : "Keeps the messages that you starred.",
    api: 1,
    collector: "collector.ts",
    owns: ["mail"],
    skill: "skill",
    permissions: { network: ["mail.example.com"], files: ["~/Library/Mail"] },
  };
  const pkg = { name: "mail", version: "1.2.0", type: "module", sowuu: manifest };
  fs.writeFileSync(join(repo, "package.json"), JSON.stringify(pkg));
  const use = zh
    ? "查找加了星标的邮件，需要引用邮件或附件时使用"
    : "Finds the messages that you starred. Use it to quote a message or an attachment";
  fs.mkdirSync(join(repo, "skill"));
  fs.writeFileSync(
    join(repo, "skill", "SKILL.md"),
    `---\nname: mail\ndescription: ${use}\n---\n\nRun \`sowuu search\` with \`--type mail\`.\n`,
  );
  const loggedOut = zh
    ? "没有登录邮件，请打开应用并登录"
    : "Nobody is logged in to Mail. Log in there";
  fs.writeFileSync(
    join(repo, "collector.ts"),
    `import { existsSync } from "node:fs";
import { defineCollector, Unavailable } from "@sowuu/sdk";
export default defineCollector((ctx) => ctx.source({
  id: "starred", title: ${JSON.stringify(zh ? "星标邮件" : "Starred messages")},
  interval: 3600, relation: "own", writes: "mail",
  async changes() {
    if (ctx.device.slug !== "dev-box" || !existsSync(${JSON.stringify(login)}))
      throw new Unavailable(${JSON.stringify(loggedOut)});
    return { items: [{ id: "one", version: "1" }] };
  },
  async fetch() { return { title: "Welcome", body: "Hello" }; },
}));`,
  );
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "one");
  return { source: `git:file://${repo}`, logOut: () => fs.rmSync(login) };
}
