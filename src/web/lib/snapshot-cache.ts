import type { Snapshot } from "./api";

/**
 * The last snapshot this device saw, kept in IndexedDB so the board paints
 * before the network answers. It is a cache, not authority: it is labelled with
 * the moment it was saved, and the live snapshot replaces it as soon as one
 * arrives. Ticket content never leaves the device because of this file.
 */

const DB_NAME = "zelio-board";
const STORE = "snapshots";
/**
 * The single slot earlier builds used for every board. Two folders served on
 * the same port, or two boards opened on one phone, painted each other's
 * tickets from it, so it is deleted on the next write and never read.
 */
const LEGACY_KEY = "last";

/**
 * Which board a cached snapshot belongs to. A local tab is named by its token,
 * which `.zelio/` keeps per folder; a phone by the board id its tunnel session
 * carries. The token is hashed so a secret never lands in IndexedDB. Without
 * either, or without WebCrypto, there is no key and nothing is cached: a blank
 * first frame is better than another board's tickets.
 */
export async function snapshotCacheKey(input: {
  token: string;
  boardId?: string | null;
}): Promise<string | null> {
  if (input.boardId) return `board:${input.boardId}`;
  if (!input.token) return null;
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;
  try {
    const digest = await subtle.digest("SHA-256", new TextEncoder().encode(input.token));
    const hex = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    return `local:${hex}`;
  } catch {
    return null;
  }
}

export interface CachedSnapshot {
  snapshot: Snapshot;
  savedAt: string;
}

function open(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, 1);
    } catch {
      resolve(null);
      return;
    }
    request.addEventListener("upgradeneeded", () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    });
    request.addEventListener("success", () => resolve(request.result));
    request.addEventListener("error", () => resolve(null));
    request.addEventListener("blocked", () => resolve(null));
  });
}

export async function readCachedSnapshot(key: string): Promise<CachedSnapshot | null> {
  const db = await open();
  if (!db) return null;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: CachedSnapshot | null) => {
      if (settled) return;
      settled = true;
      db.close();
      resolve(value);
    };
    try {
      const transaction = db.transaction(STORE, "readonly");
      const request = transaction.objectStore(STORE).get(key);
      request.addEventListener("success", () => {
        const value = request.result as CachedSnapshot | undefined;
        finish(value && value.snapshot ? value : null);
      });
      request.addEventListener("error", () => finish(null));
      transaction.addEventListener("abort", () => finish(null));
    } catch {
      finish(null);
    }
  });
}

export async function writeCachedSnapshot(
  key: string,
  snapshot: Snapshot,
  savedAt: string,
): Promise<void> {
  const db = await open();
  if (!db) return;
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      db.close();
      resolve();
    };
    try {
      const transaction = db.transaction(STORE, "readwrite");
      const store = transaction.objectStore(STORE);
      store.put({ snapshot, savedAt }, key);
      store.delete(LEGACY_KEY);
      transaction.addEventListener("complete", finish);
      transaction.addEventListener("error", finish);
      transaction.addEventListener("abort", finish);
    } catch {
      finish();
    }
  });
}
