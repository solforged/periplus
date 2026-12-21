import type { Command } from "../shared/commands";

export type Trie = Map<string, Trie | Command>;

export type Match = { kind: "command"; command: Command } | { kind: "pending"; keys: string } | { kind: "none" };

/** Builds a key trie; throws if a sequence is also a prefix of another (it could never fire). */
export function buildTrie(keymap: Record<string, Command>): Trie {
  const root: Trie = new Map();
  for (const [sequence, command] of Object.entries(keymap)) {
    const keys = [...sequence];
    let node = root;
    for (const [i, key] of keys.entries()) {
      const next = node.get(key);
      const last = i === keys.length - 1;
      if (last) {
        if (next !== undefined) throw new Error(`Key sequence "${sequence}" conflicts with another binding`);
        node.set(key, command);
      } else if (next === undefined) {
        const child: Trie = new Map();
        node.set(key, child);
        node = child;
      } else if (typeof next === "string") {
        throw new Error(`Key sequence "${sequence}" extends the binding "${keys.slice(0, i + 1).join("")}"`);
      } else {
        node = next;
      }
    }
  }
  return root;
}

/** The key's name for matching, or null if it should always reach the page (modified or named keys). */
export function keyName(event: Pick<KeyboardEvent, "key" | "ctrlKey" | "altKey" | "metaKey">): string | null {
  if (event.ctrlKey || event.altKey || event.metaKey) return null;
  return event.key.length === 1 ? event.key : null;
}

/** Feeds keys through the trie, tracking a pending multi-key prefix. */
export class KeyMatcher {
  private node: Trie;
  private pending = "";

  constructor(private readonly root: Trie) {
    this.node = root;
  }

  feed(key: string): Match {
    const next = this.node.get(key);
    if (typeof next === "string") {
      this.reset();
      return { kind: "command", command: next };
    }
    if (next !== undefined) {
      this.node = next;
      this.pending += key;
      return { kind: "pending", keys: this.pending };
    }
    if (this.pending === "") return { kind: "none" };
    // A broken sequence: start over with this key, as if it were the first.
    this.reset();
    return this.feed(key);
  }

  get isPending(): boolean {
    return this.pending !== "";
  }

  reset(): void {
    this.node = this.root;
    this.pending = "";
  }
}
