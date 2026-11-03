import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { MAX_ATTACHMENTS, MAX_IMAGE_BYTES } from "./limits.js";

/**
 * Screenshots live in the board's own state directory, beside the database and
 * the worktrees. They are gitignored because `.zelio/` is, and they are not rows
 * because a binary blob in SQLite is a backup problem. The path stored on a
 * ticket is relative to the repo, so the board can be moved without rewriting
 * every record; the prompt resolves it against the root at run time.
 */
export const ATTACHMENT_DIR = ".zelio/attachments";

export type ImageMime = "image/png" | "image/jpeg" | "image/webp" | "image/gif";

/** An attachment the client named is not on disk, or was never ours. */
export class AttachmentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AttachmentError";
  }
}

const EXTENSIONS: Record<ImageMime, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

const MIMES: Record<string, ImageMime> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

/** The name the upload route writes: a fresh id and the extension the bytes are. */
const NAME =
  /^\.zelio\/attachments\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|webp|gif)$/;

export interface Attachment {
  /** Relative to the repo root, which is what the database and the client hold. */
  path: string;
  mimeType: ImageMime;
  bytes: number;
}

/** A typed content-type is a claim; the bytes are the answer. */
export function sniffImage(bytes: Uint8Array): ImageMime | null {
  const at = (...values: number[]): boolean =>
    bytes.length >= values.length && values.every((value, index) => bytes[index] === value);
  const text = (offset: number, value: string): boolean =>
    bytes.length >= offset + value.length &&
    [...value].every((char, index) => bytes[offset + index] === char.charCodeAt(0));

  if (at(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (at(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (text(0, "GIF87a") || text(0, "GIF89a")) return "image/gif";
  if (text(0, "RIFF") && text(8, "WEBP")) return "image/webp";
  return null;
}

/** An `image/*` value this module can store, or null for everything else. */
export function imageMime(value: unknown): ImageMime | null {
  if (typeof value !== "string") return null;
  const type = value.split(";")[0]!.trim().toLowerCase();
  return (Object.values(MIMES) as string[]).includes(type) ? (type as ImageMime) : null;
}

export function isAttachmentPath(value: unknown): value is string {
  return typeof value === "string" && NAME.test(value);
}

/**
 * A list of attachment paths from the client, or null when any entry is not one
 * of ours. Dropping a bad path silently would leave the person believing their
 * screenshot is attached when it is not, which is worse than the error.
 */
export function attachmentPaths(value: unknown): string[] | null {
  if (!Array.isArray(value)) return [];
  const paths: string[] = [];
  for (const raw of value) {
    if (!isAttachmentPath(raw)) return null;
    // The same screenshot named twice is still one picture; a strict refusal
    // would turn a harmless double-send into a failed turn.
    if (!paths.includes(raw)) paths.push(raw);
  }
  return paths.length > MAX_ATTACHMENTS ? null : paths;
}

/** Writes the bytes under a fresh name. The caller has already sniffed them. */
export async function saveAttachment(
  root: string,
  bytes: Uint8Array,
  mimeType: ImageMime,
): Promise<Attachment> {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_IMAGE_BYTES) {
    throw new RangeError("that image is not a size the board can store");
  }
  const path = `${ATTACHMENT_DIR}/${randomUUID()}.${EXTENSIONS[mimeType]}`;
  const dir = join(root, ATTACHMENT_DIR);
  await mkdir(dir, { recursive: true });
  await writeFile(join(root, path), bytes);
  return { path, mimeType, bytes: bytes.byteLength };
}

/** Absolute paths, for the prompt a process reads from its own worktree. */
export function absoluteAttachments(root: string, paths: readonly string[]): string[] {
  return paths.filter(isAttachmentPath).map((path) => resolve(root, path));
}

/**
 * Drops screenshots a person decided not to use. A file that is already gone is
 * not an error: the only outcome anyone cares about is that it is not there.
 */
export async function deleteAttachments(root: string, paths: readonly string[]): Promise<void> {
  await Promise.all(
    paths.filter(isAttachmentPath).map((path) => rm(join(root, path), { force: true })),
  );
}

export interface AttachmentImage {
  type: "image";
  data: string;
  mimeType: ImageMime;
}

/**
 * The images themselves, as pi's prompt record wants them. A file that vanished
 * is an error rather than a silently text-only turn: the person attached a
 * picture, and a planner that never saw it must not pretend otherwise.
 */
export async function readAttachmentImages(
  root: string,
  paths: readonly string[],
): Promise<AttachmentImage[]> {
  // Parallel reads keep the order: the array's index is the attachment's.
  return Promise.all(
    paths.map(async (path): Promise<AttachmentImage> => {
      if (!isAttachmentPath(path)) {
        throw new AttachmentError("that attachment path is not the board's");
      }
      const ext = path.split(".").pop() ?? "";
      const mimeType = MIMES[ext];
      if (!mimeType) throw new AttachmentError("that attachment path is not the board's");
      const bytes = await readFile(join(root, path)).catch(() => null);
      if (!bytes) throw new AttachmentError(`the screenshot ${path} is gone`);
      return { type: "image", data: bytes.toString("base64"), mimeType };
    }),
  );
}
