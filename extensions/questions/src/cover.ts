// Programmatic check of a step revised after "Do it with this change". No model decides this.
import type { Json, Values } from "@sowuu/sdk";
import { isScript } from "./question.ts";
import type { Step } from "./question.ts";

export type RevisedStep = { input: Values } | { text?: string };

const EDGE =
  /[[\p{L}\p{N}]--[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]]/v;
const SPLIT = /(?:[\s`<>()[\]{}"'«»“”‘’;，。；！？、（）【】「」]|(?<!\d),(?!\d))+/g;
const ADDR =
  /@|:\/\/|^mailto:|[\p{L}\d]\.\p{L}|^(?:~|\.{1,2})?\/[\p{L}\d._-]|^[a-z]:\\|[\p{L}_-].*\/.*\/[\p{L}\d._-]|^\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?(?:\/|$)/iu;
const DATE =
  /(?<![\d.-])(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?![\d.-])|(?:(\d{4})年)?(\d{1,2})月(\d{1,2})[日号]/g;
const TIME = /(?<!\d)(\d{1,2}):(\d{2})(?::(\d{2}))?(?!\d)/g;
const IBAN = /\b[a-z]{2}\d{2}(?:[\s-]?[a-z0-9]){10,30}\b/gi;
const LONG = /(?:\+\d|\(?\d)[\d\s.\-()/_·*•]{5,}\d/g;
const NUM = /\d+(?:,\d{3})+(?:\.\d+)?|\d+(?:[.,]\d+)?/g;

const toDigit = (ch: string) => {
  let cp = ch.codePointAt(0)!;
  let n = 0;
  while (cp > 0 && /^\p{Nd}$/u.test(String.fromCodePoint(cp - 1))) {
    cp--;
    n++;
  }
  return String(n % 10);
};
const normalise = (s: string) =>
  s
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "")
    .replace(/\p{Nd}/gu, toDigit)
    .replace(/[\p{Pd}\u2212]/gu, "-");
const normSpace = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
const normNum = (s: string) => {
  const c = (
    /^\d+(?:,\d{3})+(?:\.\d+)?$/.test(s) ? s.replaceAll(",", "") : s.replace(",", ".")
  ).replace(/^0+(?=\d)/, "");
  return c.includes(".") ? c.replace(/\.?0+$/, "") || "0" : c;
};
const isEmpty = (v: Json) =>
  v === "" || (typeof v === "string" && !v.trim()) || (Array.isArray(v) && v.length === 0);

function containsWhole(h: string, n: string): boolean {
  for (let i = n ? h.indexOf(n) : -1; i >= 0; i = h.indexOf(n, i + 1)) {
    const l = !EDGE.test(n[0]!) || i === 0 || !EDGE.test(h[i - 1]!);
    const r = !EDGE.test(n.at(-1)!) || i + n.length === h.length || !EDGE.test(h[i + n.length]!);
    if (l && r) return true;
  }
  return false;
}

type NumTok = { n: string; kind: "y" | "m" | "h" | "z" | "" };

function extract(raw: string) {
  const places = new Set<string>();
  const nums: NumTok[] = [];
  const nextMonths: [number, number][] = [];
  const kept: string[] = [];
  for (const chunk of normalise(raw).split(SPLIT)) {
    const c = chunk.replace(/[.:!?]+$/, "");
    if (c && ADDR.test(c)) places.add(c.toLowerCase());
    else if (chunk) kept.push(chunk);
  }
  let rest = kept.join(" ");
  if (rest.includes("@")) places.add("@");
  if (rest.includes("://")) places.add("://");
  rest = rest
    .replace(DATE, (_, y1, m1, d1, y2, m2, d2) => {
      const [y, m, d] = m1 ? [y1, m1, d1] : [y2, m2, d2];
      if (y) nums.push({ n: normNum(y), kind: "y" });
      nums.push({ n: normNum(m), kind: "m" }, { n: normNum(d), kind: "" });
      nextMonths.push([Number(y ?? 0), Number(m)]);
      return " ";
    })
    .replace(TIME, (_, h, m, s) => {
      nums.push({ n: normNum(h), kind: "h" }, { n: normNum(m), kind: "z" });
      if (s) nums.push({ n: normNum(s), kind: "z" });
      return " ";
    })
    .replace(IBAN, (m) =>
      m.replace(/\D/g, "").length < 6
        ? m
        : (places.add(m.replace(/[\s-]+/g, "").toUpperCase()), " "),
    )
    .replace(LONG, (m) => {
      const d = m.replace(/\D/g, "");
      return d.length < 7 ? m : (places.add(d.replace(/^0+/, "") || "0"), " ");
    });
  for (const [m] of rest.matchAll(NUM)) {
    const n = normNum(m);
    if (n.split(".")[0]!.length >= 7) places.add(n);
    else nums.push({ n, kind: "" });
  }
  return { places, nums, nextMonths, rest };
}

const flat = (v: Json): string[] =>
  Array.isArray(v) ? v.flatMap(flat) : [typeof v === "string" ? v : JSON.stringify(v)];

export function checkChange(
  original: Step,
  revised: RevisedStep,
  said: string,
  cardText: string,
  uses?: { before?: Record<string, string>; after: Record<string, string> },
  now = new Date(),
): { covered: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const stepText = isScript(original)
    ? Object.values(original.input).flatMap(flat).join("\n")
    : `${original.words}\n${original.text ?? ""}`;
  const card = extract(`${cardText}\n${stepText}`);
  const user = extract(said);
  const allNums = new Set([...card.nums, ...user.nums].map((t) => t.n));
  const y0 = now.getFullYear();
  const m0 = now.getMonth() + 1;
  const freeY = new Set([String(y0), ...(m0 === 12 ? [String(y0 + 1)] : [])]);
  const freeM = new Set([String(m0), String((m0 % 12) + 1)]);
  for (const [y, m] of card.nextMonths) {
    if (m >= 1 && m <= 12) freeM.add(String((m % 12) + 1));
    if (m === 12 && y) freeY.add(String(y + 1));
  }
  const okNum = ({ n, kind }: NumTok) =>
    allNums.has(n) ||
    (kind === "y" && freeY.has(n)) ||
    (kind === "m" && freeM.has(n)) ||
    (kind === "z" && n === "0") ||
    (kind === "h" && +n > 12 && +n <= 23 && allNums.has(String(+n - 12)));
  const normSaid = normSpace(normalise(said));

  const checkText = (label: string, val: string, orig?: string, free = false) => {
    const nVal = normalise(val);
    const nOrig = orig !== undefined ? normalise(orig) : undefined;
    if (nOrig !== undefined && nVal === nOrig) return;
    const rev = extract(val);
    const okPlaces = new Set([...(orig !== undefined ? extract(orig).places : []), ...user.places]);
    for (const p of rev.places) if (!okPlaces.has(p)) reasons.push(`${label} (${p})`);
    for (const t of rev.nums) if (!okNum(t)) reasons.push(`${label} (${t.n})`);
    const ref = nOrig ?? nVal;
    const short = !free && !ref.includes("\n") && (!/\s/.test(ref) || ref.length <= 60);
    const placeOnly = rev.places.size > 0 && !rev.rest.trim();
    const numOnly =
      /\d/.test(nVal) &&
      /^[\s\d.,:/+\-()$€£¥%TZ]+$/i.test(nVal) &&
      (nOrig === undefined || /\d/.test(nOrig));
    if (short && !numOnly && !placeOnly && !containsWhole(normSaid, normSpace(nVal))) {
      reasons.push(`${label} (${val})`);
    }
  };

  if (isScript(original)) {
    if (!("input" in revised)) return { covered: false, reasons: ["step kind"] };
    for (const k of new Set([...Object.keys(original.input), ...Object.keys(revised.input)])) {
      if (!Object.hasOwn(original.input, k)) reasons.push(`new field ${k}`);
      else if (!Object.hasOwn(revised.input, k)) reasons.push(`removed field ${k}`);
      else {
        const orig = original.input[k]!;
        const v = revised.input[k]!;
        if (JSON.stringify(v) === JSON.stringify(orig)) continue;
        if (isEmpty(v) && !isEmpty(orig)) {
          reasons.push(`cleared field ${k}`);
          continue;
        }
        if (typeof v !== typeof orig || Array.isArray(v) !== Array.isArray(orig)) {
          reasons.push(`${k} (type)`);
          continue;
        }
        const origList = Array.isArray(orig) ? orig : [];
        if (
          Array.isArray(v) &&
          origList.some((o) => !v.some((x) => JSON.stringify(x) === JSON.stringify(o)))
        )
          reasons.push(`removed from ${k}`);
        for (const item of Array.isArray(v) ? v : [v]) {
          if (Array.isArray(v) && origList.some((o) => JSON.stringify(o) === JSON.stringify(item)))
            continue;
          if (typeof item === "string")
            checkText(k, item, typeof orig === "string" ? orig : undefined);
          else if (typeof item === "number") {
            const n = normNum(String(item));
            const ok =
              n.split(".")[0]!.length >= 7
                ? (typeof orig === "number" && normNum(String(orig)) === n) || user.places.has(n)
                : allNums.has(n);
            if (!ok) reasons.push(`${k} (${item})`);
          } else reasons.push(`${k} (${JSON.stringify(item)})`);
        }
      }
    }
    for (const [k, d] of Object.entries(uses?.after ?? {})) {
      if (uses?.before?.[k] !== d) reasons.push(`file (${k.replace(/^(?:disk|file):/, "")})`);
    }
  } else {
    if ("input" in revised) return { covered: false, reasons: ["step kind"] };
    if ("words" in revised && (revised as { words?: string }).words !== original.words)
      reasons.push("step act");
    if (original.text && (!revised.text || !revised.text.trim())) reasons.push("cleared text");
    else if (revised.text !== undefined) checkText("text", revised.text, original.text, true);
  }
  return { covered: reasons.length === 0, reasons: [...new Set(reasons)] };
}
