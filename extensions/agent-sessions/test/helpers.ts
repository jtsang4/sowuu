import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import type {
  CollectorContext,
  Json,
  Resource,
  SourceContent,
  SourceDefinition,
  StoredContent,
} from "@sowuu/sdk";
import { onTestFinished } from "vite-plus/test";
import { sharedNameOf } from "../../../packages/core/src/folder.ts";
import setup from "../src/collector.ts";

export const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const OLD = new Date(Date.now() - 3_600_000);

export function mkdir(name: string) {
  const dir = fs.mkdtempSync(join(tmpdir(), `sowuu-${name}-`));
  onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export function directory() {
  const dir = mkdir("sessions");
  const write = (name: string, records: unknown[] | string) => {
    const file = join(dir, name);
    const text =
      typeof records === "string" ? records : records.map((r) => `${JSON.stringify(r)}\n`).join("");
    fs.mkdirSync(dirname(file), { recursive: true });
    fs.writeFileSync(file, name.endsWith(".zst") ? zstdCompressSync(text) : text);
    fs.utimesSync(file, OLD, OLD);
  };
  return { dir, write };
}

/** `sowuu`: what Sowuu has already, by the ID of the conversation. */
export async function open(
  source: string,
  directory: string,
  keepOriginal = true,
  sowuu = new Map<string, { dir: string }>(),
  /** What the extension keeps on this device. */
  local = mkdir("local"),
) {
  const sources: SourceDefinition[] = [];
  let listCalls = 0;
  const context = {
    device: { slug: "laptop" },
    safeFileName: (name: string) => name,
    // Whatever would need another ID could not be continued in a terminal.
    safeId(text: string) {
      if (!/^[a-z0-9][a-z0-9-]{0,99}$/.test(text)) throw new Error(`Not a valid ID: ${text}`);
      return text;
    },
    resources: {
      list: async () => {
        listCalls++;
        return [...sowuu.keys()].map((n) => ({ uri: `sowuu://personal/x/laptop/${n}` }));
      },
      read: async (uri: string) => (sowuu.get(uri.split("/").at(-1)!) as Resource) ?? null,
    },
    folderName: sharedNameOf,
    localDir: async () => local,
    source: (definition: SourceDefinition) => void sources.push(definition),
  };
  await setup(context as unknown as CollectorContext);
  const definition = sources.find((s) => s.id === source)!;
  const { signal } = new AbortController();
  const params = { directory, keepOriginal };
  const list = (cursor?: Json) => definition.changes({ params, signal, cursor });
  const read = async (n: number | string, before?: SourceContent, cleared = false) => {
    const stored = before && { ...before, files: names(before.files).map((path) => ({ path })) };
    const call = { params, signal, id: `laptop/${typeof n === "string" ? n : id(n)}`, version: "" };
    return (await definition.fetch({
      ...call,
      cleared,
      stored: (stored as StoredContent) ?? null,
    }))!;
  };
  return { list, read, listCalls: () => listCalls };
}
export const names = (files: object = {}) => Object.keys(files).sort();
export const unpack = (content: unknown) => zstdDecompressSync(content as Uint8Array).toString();
