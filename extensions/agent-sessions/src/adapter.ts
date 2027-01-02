import type { Piece } from "./files.ts";
import type { Typed } from "./history.ts";
import type { Session, Whole } from "./session.ts";

/** How to read what one agent keeps on this device. */
export interface Adapter {
  /** Where it keeps its conversations. */
  directories: string[];
  /** The files of each conversation, beginning with its own newest transcript. */
  find(directories: string[]): Promise<Map<string, Piece[]>>;
  /** Conversations of agents that `find` put with the one that started them. */
  absorbed?(): { id: string; into: string }[];
  /** Called for what `find` returned last. */
  read(id: string, pieces: Piece[]): Promise<Whole>;
  /** Where the original of a file goes, below `original/`. */
  name(piece: Piece, id: string): string;
  /** What somebody typed in the terminal, by the ID of the conversation. It can be there longer than the conversation. */
  typed?(directories: string[]): Promise<Map<string, Typed[]>>;
  /**
   * After how many days without a change its program deletes a conversation. Null if that is not known now. Without this, it
   * never does, as far as anybody knows, so a conversation that is missing was deleted by the user.
   */
  keeps?(directories: string[]): Promise<number | null>;
  /** Reads `original/session.jsonl` alone. For an agent that deletes its transcripts while Sowuu still has them. */
  parse?(records: Iterable<unknown>): Session;
}

/**
 * What an agent did, whose beginning is gone at the source, is stored beside what was stored before. `from`
 * tells such parts apart.
 */
export const laterPart = (id: string, from: unknown) => `${id}-from-${String(from)}`;

/** Puts each conversation of an agent with the one that began it all, through those in between. */
export function families(
  ids: Iterable<string>,
  parentOf: (id: string) => string | null | undefined,
): { children: Map<string, string[]>; absorbed: { id: string; into: string }[] } {
  const known = new Set(ids);
  const children = new Map<string, string[]>();
  const absorbed: { id: string; into: string }[] = [];
  for (const id of known) {
    const passed = new Set<string>();
    let root = id;
    for (;;) {
      const parent = parentOf(root);
      if (!parent || !known.has(parent) || passed.has(root)) break;
      passed.add(root);
      root = parent;
    }
    if (root === id) continue;
    absorbed.push({ id, into: root });
    children.set(root, [...(children.get(root) ?? []), id]);
  }
  return { children, absorbed };
}
