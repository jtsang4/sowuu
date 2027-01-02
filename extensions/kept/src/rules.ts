/**
 * Which program reads which address, and how its answer becomes text. Each built-in rule follows the public
 * source of its program, which the tests name. An answer of any other shape is an error, not a text.
 */
import * as fs from "node:fs";
import { join } from "node:path";
import { parseDocument } from "htmlparser2";

export interface Reading {
  text: string;
  comments?: string;
  /** What is missing. Then a difference in the comments says nothing. */
  partial?: string;
}

export interface Rule {
  id: string;
  name: string;
  match: RegExp;
  program: string;
  args(url: string, parts: Record<string, string>): string[];
  /** Throws if the answer is not what it should be. */
  read(answer: string, parts: Record<string, string>): Reading;
  login?: { command: string; isMissing(code: unknown, errors: string): boolean };
}

interface Comment {
  who?: string;
  when?: string;
  state?: string;
  quote?: string;
  text: string;
}

type Data = Record<string, unknown>;
const isData = (value: unknown): value is Data =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown): string => (typeof value === "string" ? value : "");

/** The value below names joined by dots. */
const below = (value: unknown, path: string): unknown =>
  path.split(".").reduce<unknown>((v, name) => (isData(v) ? v[name] : undefined), value);

function need(value: unknown, path: string): string {
  const found = below(value, path);
  if (typeof found !== "string") throw new Error(`The answer has no \`${path}\`.`);
  return found;
}

function listAt(value: unknown, path: string, allowNull = false): Data[] {
  const found = below(value, path);
  if (allowNull && found === null) return [];
  if (!Array.isArray(found) || !found.every(isData))
    throw new Error(`The answer has no \`${path}\`.`);
  return found;
}

const minute = (iso: unknown): string => str(iso).slice(0, 16).replace("T", " ");

function inMarkdown(comments: Comment[]): string {
  return comments
    .filter((c) => c.text.trim())
    .map(({ who, when, state, quote, text }) => {
      const head = [who, when, state].filter(Boolean).join(" · ") || "Comment";
      const quoted = quote?.trim() ? `> ${quote.trim().replace(/\n/g, "\n> ")}\n\n` : "";
      return `### ${head}\n\n${quoted}${text.trim()}`;
    })
    .join("\n\n");
}

const issue = (title: string, state: string, who: string, when: unknown, body: string): string =>
  `# ${title}\n\n${state}, by ${who} on ${str(when).slice(0, 10)}\n\n${body}`.trim();

const file = (path: string, answer: string): Reading => {
  if (answer.includes("\0")) throw new Error("The file is not text.");
  const name = decodeURIComponent(path).split("/").at(-1)!;
  const trimmed = answer.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (
        !name.toLowerCase().endsWith(".json") &&
        Array.isArray(parsed) &&
        parsed.length > 0 &&
        parsed.every(
          (item) =>
            isData(item) && ["name", "path", "sha", "type"].every((name) => str(item[name])),
        )
      ) {
        throw new Error("The address leads to a directory, not a file.");
      }
      if (
        isData(parsed) &&
        ((typeof parsed.message === "string" && typeof parsed.documentation_url === "string") ||
          (parsed.encoding === "base64" &&
            typeof parsed.content === "string" &&
            typeof parsed.sha === "string"))
      ) {
        throw new Error("The answer is metadata or an error, not the file text.");
      }
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  const isText = /\.(?:md|markdown|txt)$/i.test(name);
  return { text: `# ${name}\n\n${isText ? answer : `\`\`\`\`\n${answer.trimEnd()}\n\`\`\`\``}` };
};

const github = {
  name: "GitHub",
  program: "gh",
  // `gh help exit-codes`. An expired login ends with 1 and this message.
  login: {
    command: "gh auth login",
    isMissing: (code: unknown, errors: string) => code === 4 || /\bHTTP 401\b/.test(errors),
  },
};

const gitlab = {
  name: "GitLab",
  program: "glab",
  login: {
    command: "glab auth login",
    isMissing: (_: unknown, errors: string) =>
      /\b401 Unauthorized\b|run `glab auth login/.test(errors),
  },
};

const note = (n: Data): Comment => {
  const body = need(n, "body");
  const created = need(n, "created_at");
  return {
    who: str(below(n, "author.username")),
    when: minute(created),
    state: n.resolved === true ? "resolved" : undefined,
    text: n.system === true ? "" : body,
  };
};

const readGitlab = (answer: string, comments: (data: unknown) => Data[]): Reading => {
  const data: unknown = JSON.parse(answer);
  const who = need(data, "author.username");
  const created = need(data, "created_at");
  const rawBody = below(data, "description");
  if (rawBody !== null && typeof rawBody !== "string")
    throw new Error("The answer has no `description`.");
  return {
    text: issue(need(data, "title"), need(data, "state"), who, created, rawBody ?? ""),
    comments: inMarkdown(comments(data).map(note)),
  };
};

export const BUILT_IN: readonly Rule[] = [
  {
    id: "feishu",
    name: "Feishu",
    match:
      /^https:\/\/[a-z0-9-]+\.(?:feishu\.cn|larksuite\.com)\/(?:docx|wiki)\/[A-Za-z0-9]+(?:\?.*)?$/,
    program: "lark-cli",
    args: (url) => ["docs", "+fetch", "--doc", url, "--doc-format", "markdown", "--as", "user"],
    read(answer) {
      const data: unknown = JSON.parse(answer);
      if (below(data, "ok") !== true) throw new Error("The answer does not say `ok`.");
      const text = need(data, "data.document.content");
      const given = below(data, "data.document.reference_map.comments");
      if (given !== undefined && given !== null && !isData(given))
        throw new Error("The answer has unexpected `comments`.");
      const { tips, ...comments }: Data = isData(given) ? given : {};
      const parts = Object.values(comments).flatMap((c) => {
        const xml = need(c, "data");
        const elements = parseDocument(xml, { xmlMode: true }).children.filter(
          (n) => "children" in n,
        );
        if (elements.length === 0) throw new Error("The answer has an unexpected comment format.");
        return elements.map((comment) => {
          const inside = (name: string) =>
            comment.children
              .filter((n) => "name" in n && n.name === name)
              .map((n) => ("children" in n ? textOf(n.children) : ""));
          const msgs = inside("msg");
          const quotes = inside("quote");
          if (msgs.length === 0 && quotes.length === 0)
            throw new Error("The answer has an unexpected comment format.");
          return { quote: quotes.join("\n"), text: msgs.join("\n\n") };
        });
      });
      return {
        text,
        comments: inMarkdown(parts),
        partial:
          tips !== undefined || below(data, "data.document.tips")
            ? "Feishu did not return everything, such as all comments."
            : undefined,
      };
    },
    login: {
      command: "lark-cli auth login",
      isMissing: (_, errors) =>
        ["authentication", "config"].includes(str(below(jsonIn(errors), "error.type"))),
    },
  },
  {
    ...github,
    id: "github-issue",
    match: /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?<kind>issues|pull)\/\d+$/,
    args: (url, { kind }) =>
      kind === "pull"
        ? ["pr", "view", url, "--json", "title,body,author,createdAt,state,comments,reviews"]
        : ["issue", "view", url, "--json", "title,body,author,createdAt,state,comments"],
    read(answer, { kind }) {
      const data: unknown = JSON.parse(answer);
      const all: (Data & { body: string; at: string; state?: string })[] = listAt(
        data,
        "comments",
      ).map((c) => ({
        ...c,
        body: need(c, "body"),
        at: need(c, "createdAt"),
      }));
      if (kind === "pull") {
        all.push(
          // A review that the person has not sent yet has no time.
          ...listAt(data, "reviews").flatMap((r) => {
            if (r.submittedAt === null) return [];
            if (r.body !== undefined && r.body !== null && typeof r.body !== "string")
              throw new Error("The answer has an unexpected review `body`.");
            return [
              { ...r, body: str(r.body), state: need(r, "state"), at: need(r, "submittedAt") },
            ];
          }),
        );
      }
      const comments = all
        .toSorted((a, b) => (a.at < b.at ? -1 : 1))
        .map((c) => ({
          who: str(below(c, "author.login")),
          when: minute(c.at),
          state: str(c.state).toLowerCase().replace("commented", ""),
          // An approval often has no words.
          text: str(c.body) || (c.state === "APPROVED" ? "Approved" : ""),
        }));
      const state = need(data, "state").toLowerCase();
      const who = need(data, "author.login");
      const created = need(data, "createdAt");
      return {
        text: issue(need(data, "title"), state, who, created, need(data, "body")),
        comments: inMarkdown(comments),
      };
    },
  },
  {
    ...github,
    id: "github-file",
    match:
      /^https:\/\/github\.com\/(?<repo>[\w.-]+\/[\w.-]+)\/blob\/(?<ref>\w[^/?#]*)\/(?<path>[^?#]+)$/,
    args: (_, { repo, ref, path }) => [
      "api",
      `repos/${repo}/contents/${path}?ref=${ref}`,
      "-H",
      "Accept: application/vnd.github.raw+json",
    ],
    read: (answer, { path }) => file(path!, answer),
  },
  {
    ...gitlab,
    id: "gitlab-issue",
    match: /^(?<repo>https:\/\/[^/?#]+\/[\w./-]+?)\/-\/issues\/(?<number>\d+)$/,
    args: (_, { repo, number }) => [
      "issue",
      "view",
      number!,
      "-R",
      repo!,
      "--comments",
      "--per-page",
      "100",
      "--output",
      "json",
    ],
    read: (answer) => readGitlab(answer, (data) => listAt(data, "Notes", true)),
  },
  {
    ...gitlab,
    id: "gitlab-mr",
    match: /^(?<repo>https:\/\/[^/?#]+\/[\w./-]+?)\/-\/merge_requests\/(?<number>\d+)$/,
    args: (_, { repo, number }) => [
      "mr",
      "view",
      number!,
      "-R",
      repo!,
      "--comments",
      "--per-page",
      "100",
      "--output",
      "json",
    ],
    read: (answer) =>
      readGitlab(answer, (data) =>
        listAt(data, "Discussions", true).flatMap((d) => listAt(d, "notes", true)),
      ),
  },
];

const textOf = (nodes: ReturnType<typeof parseDocument>["children"]): string =>
  nodes
    .map((n) => (n.type === "text" ? n.data : "children" in n ? textOf(n.children) : ""))
    .join("");

function jsonIn(text: string): unknown {
  try {
    return JSON.parse(text.slice(text.indexOf("{")));
  } catch {
    return undefined;
  }
}

/** What an agent writes for a program that has no rule yet. It is data, and it stays on this device. */
interface Written {
  id: string;
  name?: string;
  match: string;
  program: string;
  /** `{url}`, `{name}` or `{name:uri}` stand for the address and named parts of it. */
  args: string[];
  /** Where the text is, if the answer is JSON. Names joined by dots. */
  text?: string;
  heading?: string;
  login?: string;
  loginError?: string;
}

function compile(raw: unknown): Rule {
  const r = raw as Written;
  for (const name of ["id", "match", "program"] as const) {
    if (typeof r?.[name] !== "string" || !r[name]) throw new Error(`The rule needs \`${name}\`.`);
  }
  for (const name of ["name", "text", "heading", "login", "loginError"] as const) {
    if (r[name] !== undefined && typeof r[name] !== "string")
      throw new Error(`\`${name}\` has to be a text.`);
  }
  if (!Array.isArray(r.args) || !r.args.every((arg) => typeof arg === "string"))
    throw new Error("`args` has to be a list of texts.");
  const missing = r.loginError && new RegExp(r.loginError, "i");
  return {
    id: r.id,
    name: r.name ?? r.id,
    match: new RegExp(r.match),
    program: r.program,
    args: (url, parts) =>
      r.args.map((arg) =>
        arg.replace(/\{(\w+)(:uri)?\}/g, (_, name: string, uri?: string) => {
          const value = name === "url" ? url : parts[name];
          if (value === undefined) throw new Error(`\`match\` has no part \`${name}\`.`);
          // The program would take it for one of its options.
          if (value.startsWith("-")) throw new Error(`\`${name}\` begins with a hyphen.`);
          return uri ? encodeURIComponent(value) : value;
        }),
      ),
    read(answer) {
      if (!r.text) return { text: answer };
      const data: unknown = JSON.parse(answer);
      const text = need(data, r.text);
      return { text: r.heading ? `# ${need(data, r.heading)}\n\n${text}` : text };
    },
    ...(r.login && {
      login: {
        command: r.login,
        isMissing: (_, errors) => Boolean(missing && missing.test(errors)),
      },
    }),
  };
}

const fileIn = (localDir: string) => join(localDir, "rules.json");

function written(localDir: string): Written[] {
  const path = fileIn(localDir);
  return fs.existsSync(path) ? (JSON.parse(fs.readFileSync(path, "utf8")) as Written[]) : [];
}

/** Takes the place of a rule with the same ID. */
export function addRule(localDir: string, raw: unknown): Rule {
  const rule = compile(raw);
  const others = written(localDir).filter((r) => r.id !== rule.id);
  fs.mkdirSync(localDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(fileIn(localDir), JSON.stringify([...others, raw], null, 2), { mode: 0o600 });
  return rule;
}

export function removeRule(localDir: string, id: string): boolean {
  const all = written(localDir);
  const others = all.filter((r) => r.id !== id);
  if (others.length === all.length) return false;
  fs.writeFileSync(fileIn(localDir), JSON.stringify(others, null, 2), { mode: 0o600 });
  return true;
}

export const writtenRules = (localDir: string): Rule[] => written(localDir).map(compile);

export interface Match {
  rule: Rule;
  args: string[];
  parts: Record<string, string>;
  /** What the person is asked about: the program, and where it takes their login if that is not fixed. */
  consent: string;
}

/** The program for an address, or null for an ordinary web page. */
export function matchRule(url: string, localDir: string): Match | null {
  for (const rule of [...writtenRules(localDir), ...BUILT_IN]) {
    const found = rule.match.exec(url);
    if (!found) continue;
    const parts = { ...found.groups };
    const { host } = new URL(url);
    const isElsewhere = rule.program === "glab" && host !== "gitlab.com";
    return {
      rule,
      parts,
      args: rule.args(url, parts),
      consent: rule.program + (isElsewhere ? ` on ${host}` : ""),
    };
  }
  return null;
}

/** Summarises which addresses a locally allowed program covers, in plain words. */
export function describeScope(urls: string[], program: string, localDir: string): string {
  if (urls.length === 1) return urls[0]!;
  if (urls.length === 2 && urls[0]!.length + urls[1]!.length <= 120)
    return `${urls[0]}, ${urls[1]}`;
  if (urls.length > 1) {
    const hosts = [
      ...new Set(
        urls.map((u) => {
          try {
            return new URL(u).host;
          } catch {
            return u;
          }
        }),
      ),
    ];
    const head = hosts.slice(0, 3).join(", ");
    return hosts.length > 3 ? `${head} … (${urls.length})` : `${head} (${urls.length})`;
  }
  const base = program.split(" on ")[0];
  const matched = [...writtenRules(localDir), ...BUILT_IN].filter((r) => r.program === base);
  if (matched.length > 0) return [...new Set(matched.map((r) => r.name))].join(", ");
  return program;
}
