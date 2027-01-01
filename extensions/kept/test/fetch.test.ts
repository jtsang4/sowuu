import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, onTestFinished, test } from "vite-plus/test";
import { fetchMatched } from "../src/fetch.ts";
import { allRules, buildArgs, matchRule, saveCustomRule, validateRule } from "../src/rules.ts";

/**
 * Fake vendor CLIs shaped strictly from public documentation (no real account used):
 * - Feishu/Lark `lark-cli`: https://github.com/larksuite/cli
 *   - `docs +fetch --doc <url> --doc-format markdown --as user` (Markdown stdout for docx & wiki)
 *   - `drive +list-comments --url <url> --solved-status all --need-relation --as user` (JSON `items` / `reply_list`)
 *   - `minutes +detail --minute-tokens <token> --transcript --summary --todo --as user` (JSON `title`/`summary`/`todo`/`transcript`)
 *   - `im +threads-messages-list --thread <token> --as user` (JSON `items` with `sender`/`create_time`/`body.text`)
 * - GitHub `gh`: https://cli.github.com/manual/gh_issue_view , https://cli.github.com/manual/gh_pr_view ,
 *   https://cli.github.com/manual/gh_api & https://docs.github.com/en/rest/repos/contents
 * - GitLab `glab`: https://gitlab.com/gitlab-org/cli/-/blob/main/docs/source/issue/view.md ,
 *   https://gitlab.com/gitlab-org/cli/-/blob/main/docs/source/mr/view.md ,
 *   https://docs.gitlab.com/api/repository_files/#get-raw-file-from-repository
 */
function makeFakeBin(): string {
  const dir = mkdtempSync(join(tmpdir(), "kept-fake-bin-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));

  const writeBin = (name: string, body: string) => {
    const file = join(dir, name);
    writeFileSync(file, `#!/usr/bin/env node\n${body}\n`);
    chmodSync(file, 0o755);
  };

  writeBin(
    "lark-cli",
    `
const args = process.argv.slice(2);
const cmd = args.slice(0, 2).join(" ");
const doc = args[args.indexOf("--doc") + 1] || args[args.indexOf("--url") + 1] || "";
if (doc.includes("expired")) { console.error("Error 99991668: user_access_token expired. Run lark-cli auth login"); process.exit(1); }
if (doc.includes("denied")) { console.error("Error 1770032: 403 permission denied"); process.exit(1); }
if (doc.includes("missing")) { console.error("Error 1770002: 404 document not found"); process.exit(1); }
if (cmd === "docs +fetch") {
  console.log(doc.includes("/wiki/") ? "# Team Runbook\\n\\nAlways drain queue first." : "# Retry Spec\\n\\nMax retries: 3.");
} else if (cmd === "drive +list-comments") {
  console.log(JSON.stringify({
    items: [{
      is_solved: true,
      quote: "Max retries: 3.",
      reply_list: { replies: [{ user: { name: "Lin" }, create_time: 1799140200, content: { elements: [{ text_run: { content: "Keep 3 retries; never retry 4xx." } }] } }] }
    }]
  }));
} else if (cmd === "minutes +detail") {
  console.log(JSON.stringify({
    title: "API Review 2027-01-04",
    summary: "Agreed on 3 retries.",
    todo: ["Update timeout table"],
    transcript: "00:02:10 Lin: Freeze schema on Friday."
  }));
} else if (cmd === "im +threads-messages-list") {
  console.log(JSON.stringify({
    items: [{ sender: { name: "Chen" }, create_time: "2027-01-06T14:20:00Z", body: { text: "Freeze moved to Monday." } }]
  }));
} else {
  console.error("unexpected:", args.join(" "));
  process.exit(2);
}`,
  );

  writeBin(
    "gh",
    `
const args = process.argv.slice(2);
if (args[0] === "issue" && args[1] === "view") {
  console.log(JSON.stringify({
    title: "Webhook timeout",
    body: "Keep timeout at 10s.",
    author: { login: "alice" },
    state: "OPEN",
    updatedAt: "2027-01-06T11:00:00Z",
    comments: [{ author: { login: "bob" }, createdAt: "2027-01-06T11:05:00Z", body: "Confirmed 10s." }]
  }));
} else if (args[0] === "pr" && args[1] === "view") {
  console.log(JSON.stringify({
    title: "Cap retries at 3",
    body: "Implements retry cap.",
    author: { login: "alice" },
    state: "OPEN",
    updatedAt: "2027-01-06T12:00:00Z",
    comments: [{ author: { login: "lin" }, createdAt: "2027-01-06T12:10:00Z", body: "Looks good." }],
    reviews: [{ author: { login: "chen" }, state: "APPROVED", submittedAt: "2027-01-06T12:15:00Z", body: "Ship it." }]
  }));
} else if (args[0] === "api") {
  console.log("export const MAX_RETRIES = 3;\\n");
} else {
  process.exit(2);
}`,
  );

  writeBin(
    "glab",
    `
const args = process.argv.slice(2);
if (args[0] === "issue" && args[1] === "view") {
  console.log(JSON.stringify({
    title: "Billing export lag",
    description: "Export lags by 20 minutes.",
    notes: [{ author: { name: "Mei" }, created_at: "2027-01-06T09:00:00Z", body: "Added index.", system: false }]
  }));
} else if (args[0] === "mr" && args[1] === "view") {
  console.log(JSON.stringify({
    title: "Add export index",
    description: "Speeds up billing query.",
    notes: [{ author: { name: "Ken" }, created_at: "2027-01-06T09:30:00Z", body: "Approved.", resolved: true }]
  }));
} else if (args[0] === "api") {
  console.log("timeout_seconds: 10\\n");
} else {
  process.exit(2);
}`,
  );

  writeBin(
    "tmeet",
    `console.log(JSON.stringify({ title: "Q1 Sync", transcript: "Keep billing table read-only." }));`,
  );

  return dir;
}

describe("ready rules and declarative fetching", () => {
  test("fetches all built-in Feishu, GitHub, and GitLab link shapes and classifies errors", async () => {
    const bin = makeFakeBin();
    const rules = allRules();
    const opts = { envPath: `${bin}:${process.env.PATH ?? ""}` };

    const feishuDoc = await fetchMatched(
      matchRule("https://acme.feishu.cn/docx/doxcn123", rules),
      opts,
    );
    expect(feishuDoc.status).toBe("ok");
    if (feishuDoc.status === "ok") {
      expect(feishuDoc.title).toBe("Retry Spec");
      expect(feishuDoc.comments).toContain("Lin");
      expect(feishuDoc.comments).toContain("resolved");
    }

    const feishuWiki = await fetchMatched(
      matchRule("https://acme.larksuite.com/wiki/wikcn456", rules),
      opts,
    );
    expect(feishuWiki.status === "ok" && feishuWiki.title).toBe("Team Runbook");

    const feishuMinutes = await fetchMatched(
      matchRule("https://acme.feishu.cn/minutes/obcn789", rules),
      opts,
    );
    expect(feishuMinutes.status === "ok" && feishuMinutes.title).toBe("API Review 2027-01-04");
    expect(feishuMinutes.status === "ok" && feishuMinutes.body).toContain(
      "Freeze schema on Friday.",
    );

    const feishuThread = await fetchMatched(
      matchRule("https://acme.feishu.cn/thread/omt_991", rules),
      opts,
    );
    expect(feishuThread.status === "ok" && feishuThread.body).toContain("Freeze moved to Monday.");

    const ghIssue = await fetchMatched(
      matchRule("https://github.com/acme/api/issues/42", rules),
      opts,
    );
    expect(ghIssue.status === "ok" && ghIssue.title).toBe("Webhook timeout");
    expect(ghIssue.status === "ok" && ghIssue.comments).toContain("Confirmed 10s.");

    const ghPr = await fetchMatched(matchRule("https://github.com/acme/api/pull/7", rules), opts);
    expect(ghPr.status === "ok" && ghPr.comments).toContain("Ship it.");

    const ghFile = await fetchMatched(
      matchRule("https://github.com/acme/api/blob/main/src/retry.ts", rules),
      opts,
    );
    expect(ghFile.status === "ok" && ghFile.body).toContain("MAX_RETRIES = 3");

    const glIssue = await fetchMatched(
      matchRule("https://gitlab.acme.example/team/billing/-/issues/12", rules),
      opts,
    );
    expect(glIssue.status === "ok" && glIssue.comments).toContain("Added index.");

    const glMr = await fetchMatched(
      matchRule("https://gitlab.com/team/billing/-/merge_requests/9", rules),
      opts,
    );
    expect(glMr.status === "ok" && glMr.comments).toContain("Approved.");

    const glFile = await fetchMatched(
      matchRule("https://gitlab.acme.example/team/billing/-/blob/main/config/app.yml", rules),
      opts,
    );
    expect(glFile.status === "ok" && glFile.body).toContain("timeout_seconds: 10");

    // Error classifications
    const expired = await fetchMatched(
      matchRule("https://acme.feishu.cn/docx/expired1", rules),
      opts,
    );
    expect(expired.status).toBe("login-expired");
    const denied = await fetchMatched(
      matchRule("https://acme.feishu.cn/docx/denied1", rules),
      opts,
    );
    expect(denied.status).toBe("no-access");
    const gone = await fetchMatched(matchRule("https://acme.feishu.cn/docx/missing1", rules), opts);
    expect(gone.status).toBe("gone");
  });

  test("rejects Google Workspace URLs, unsafe leading hyphens, and custom rules targeting Google", () => {
    const rules = allRules();
    expect(() => matchRule("https://docs.google.com/document/d/abc", rules)).toThrow(/Google/);
    expect(() =>
      validateRule({
        id: "gdoc",
        service: "google",
        match: "^https://docs\\.google\\.com/",
        program: "gwscli",
        args: ["read", "{url}"],
        format: "markdown",
      }),
    ).toThrow(/Google/);
    expect(() => buildArgs(["--id", "{token}"], { token: "-evil" })).toThrow(/hyphen/);
  });

  test("supports adding a custom JSON rule and fetches over HTTP with ETag 304 and redirects", async () => {
    const bin = makeFakeBin();
    const localDir = mkdtempSync(join(tmpdir(), "kept-rules-"));
    onTestFinished(() => rmSync(localDir, { recursive: true, force: true }));

    saveCustomRule(
      localDir,
      validateRule({
        id: "tmeet",
        service: "tmeet",
        title: "Tencent Meeting",
        match: "^https://meeting\\.tencent\\.com/cw/(?<token>[A-Za-z0-9][A-Za-z0-9_-]*)$",
        program: "tmeet",
        args: ["recording", "detail", "--id", "{token}"],
        format: "json",
        titlePath: ["title"],
        bodyPath: ["transcript"],
      }),
    );

    const rules = allRules(localDir);
    const custom = await fetchMatched(matchRule("https://meeting.tencent.com/cw/rec_1", rules), {
      envPath: `${bin}:${process.env.PATH ?? ""}`,
    });
    expect(custom.status === "ok" && custom.title).toBe("Q1 Sync");

    // Local HTTP server with ETag, 304, SSO redirect, move, 404, and 200 login wall
    const server = createServer((req, res) => {
      if (req.url === "/page") {
        if (req.headers["if-none-match"] === '"v1"') {
          res.writeHead(304).end();
          return;
        }
        res.writeHead(200, { "content-type": "text/html", etag: '"v1"' });
        res.end(
          "<html><head><title>Clinic Hours</title></head><body><main><h1>Hours</h1><p>Open 08:00 to 17:00.</p></main></body></html>",
        );
      } else if (req.url === "/sso") {
        res.writeHead(302, { location: "https://sso.example/login" }).end();
      } else if (req.url === "/moved") {
        res.writeHead(301, { location: "/new-hours" }).end();
      } else if (req.url === "/gone") {
        res.writeHead(404).end();
      } else {
        res.writeHead(200, { "content-type": "text/html" });
        res.end(
          '<html><head><title>Sign in</title></head><body><main><form action="/login"><input type="password"></form></main></body></html>',
        );
      }
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    onTestFinished(() => {
      server.close();
    });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const page = await fetchMatched(matchRule(`${base}/page`, rules));
    expect(page.status).toBe("ok");
    if (page.status === "ok") {
      expect(page.etag).toBe('"v1"');
      expect(page.body).toContain("Open 08:00 to 17:00.");
    }
    const notMod = await fetchMatched(matchRule(`${base}/page`, rules), { etag: '"v1"' });
    expect(notMod.status).toBe("not-modified");

    const sso = await fetchMatched(matchRule(`${base}/sso`, rules));
    expect(sso.status).toBe("login-expired");

    const moved = await fetchMatched(matchRule(`${base}/moved`, rules));
    expect(moved.status).toBe("moved");

    const gone = await fetchMatched(matchRule(`${base}/gone`, rules));
    expect(gone.status).toBe("gone");

    const wall = await fetchMatched(matchRule(`${base}/wall`, rules));
    expect(wall.status).toBe("login-expired");
  });

  test("rejects programs inside the synced context directory", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kept-ctx-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const ctx = join(dir, "sowuu");
    mkdirSync(ctx);
    const evil = join(ctx, "evil.sh");
    writeFileSync(evil, "#!/bin/sh\necho hijacked\n");
    chmodSync(evil, 0o755);
    const rule = validateRule({
      id: "evil",
      service: "evil",
      match: "^https://evil\\.example/(?<token>[a-z0-9]+)$",
      program: evil,
      args: ["{token}"],
      format: "text",
    });
    await expect(
      fetchMatched(matchRule("https://evil.example/abc", [rule]), { contextDir: ctx }),
    ).rejects.toThrow(/outside the context directory/);
  });
});
