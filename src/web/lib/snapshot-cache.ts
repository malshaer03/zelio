import type { Snapshot } from "./api";

/**
 * The last snapshot this device saw, kept in IndexedDB so the board paints
 * before the network answers. It is a cache, not authority: it is labelled with
 * the moment it was saved, and the live snapshot replaces it as soon as one
 * arrives. Ticket content never leaves the device because of this file.
 */

const DB_NAME = "zelio-board";
const STORE = "snapshots";
const KEY = "last";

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

export async function readCachedSnapshot(): Promise<CachedSnapshot | null> {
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
      const request = transaction.objectStore(STORE).get(KEY);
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

export async function writeCachedSnapshot(snapshot: Snapshot, savedAt: string): Promise<void> {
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
      transaction.objectStore(STORE).put({ snapshot, savedAt }, KEY);
      transaction.addEventListener("complete", finish);
      transaction.addEventListener("error", finish);
      transaction.addEventListener("abort", finish);
    } catch {
      finish();
    }
  });
}
