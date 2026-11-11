import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  AttachmentError,
  absoluteAttachments,
  attachmentPaths,
  imageMime,
  readAttachmentImages,
  saveAttachment,
  sniffImage,
} from "../src/attachments.js";
import { ZelioDb } from "../src/db/db.js";
import { MAX_ATTACHMENTS, MAX_IMAGE_BYTES } from "../src/limits.js";
import { buildPrompt, renderScreenshots, runOrchestrator } from "../src/orchestrator/runtime.js";
import { buildTicketPrompt } from "../src/run/prompt.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";

const PORT = 7400;
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://${HOST}`;

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
const GIF = new Uint8Array([...Buffer.from("GIF89a"), 0, 0]);
const WEBP = new Uint8Array([...Buffer.from("RIFF"), 0, 0, 0, 0, ...Buffer.from("WEBP"), 0]);
const TEXT = new Uint8Array(Buffer.from("not an image at all"));

const made: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "zelio-attachments-"));
  made.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("reading an image out of a claimed type", () => {
  it("recognises the four formats the picker offers", () => {
    expect(sniffImage(PNG)).toBe("image/png");
    expect(sniffImage(JPEG)).toBe("image/jpeg");
    expect(sniffImage(GIF)).toBe("image/gif");
    expect(sniffImage(WEBP)).toBe("image/webp");
  });

  it("does not trust a label without bytes behind it", () => {
    expect(sniffImage(TEXT)).toBeNull();
    expect(sniffImage(new Uint8Array())).toBeNull();
  });

  it("accepts a content-type with parameters, and refuses svg", () => {
    expect(imageMime("image/png; charset=binary")).toBe("image/png");
    expect(imageMime("IMAGE/JPEG")).toBe("image/jpeg");
    expect(imageMime("image/svg+xml")).toBeNull();
    expect(imageMime(undefined)).toBeNull();
  });
});

const path = (name: string) => `.zelio/attachments/${name}.png`;

describe("the paths a client hands back", () => {
  it("accepts the board's own paths, once each", () => {
    const one = path("0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f");
    expect(attachmentPaths([one, one])).toEqual([one]);
  });

  it("refuses traversal, absolute paths and files it did not write", () => {
    expect(attachmentPaths(["../../etc/passwd"])).toBeNull();
    expect(attachmentPaths(["/tmp/0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f.png"])).toBeNull();
    expect(attachmentPaths(["notes.png"])).toBeNull();
    expect(attachmentPaths([12])).toBeNull();
  });

  it("caps a turn at the same number the picker does", () => {
    const many = Array.from({ length: MAX_ATTACHMENTS + 1 }, (_, i) =>
      path(`${String(i).padStart(8, "0")}-0f0f-4f0f-8f0f-0f0f0f0f0f0f`),
    );
    expect(attachmentPaths(many)).toBeNull();
    expect(attachmentPaths(many.slice(0, MAX_ATTACHMENTS))).toHaveLength(MAX_ATTACHMENTS);
  });
});

describe("storing a screenshot", () => {
  it("writes it under .zelio/attachments and reads the same bytes back", async () => {
    const root = tempDir();
    const saved = await saveAttachment(root, PNG, "image/png");

    expect(saved.path.startsWith(".zelio/attachments/")).toBe(true);
    expect(saved.mimeType).toBe("image/png");
    expect(readFileSync(join(root, saved.path))).toEqual(Buffer.from(PNG));

    const images = await readAttachmentImages(root, [saved.path]);
    expect(images).toEqual([
      { type: "image", data: Buffer.from(PNG).toString("base64"), mimeType: "image/png" },
    ]);
  });

  it("says a vanished screenshot is gone instead of planning without it", async () => {
    const root = tempDir();
    const missing = ".zelio/attachments/0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f.png";
    await expect(readAttachmentImages(root, [missing])).rejects.toBeInstanceOf(AttachmentError);
  });
});

describe("the prompt a screenshot produces", () => {
  it("names the images and tells the planner not to treat them as repo files", () => {
    const block = renderScreenshots(["/repo/.zelio/attachments/a.png"]);
    expect(block).toContain("<screenshots>");
    expect(block).toContain("/repo/.zelio/attachments/a.png");
    expect(block).toContain("Look at");
    expect(renderScreenshots([])).toBe("");
  });

  it("puts the screenshot block in the planner prompt", () => {
    const prompt = buildPrompt(
      [{ role: "user", content: "match this screen" }],
      "",
      null,
      [],
      null,
      "new-task",
      0,
      null,
      ["/repo/.zelio/attachments/a.png"],
    );
    expect(prompt).toContain("<screenshots>");
    expect(prompt).toContain("/repo/.zelio/attachments/a.png");
  });

  it("gives the coding agent absolute paths, not paths inside its worktree", async () => {
    const root = tempDir();
    const saved = await saveAttachment(root, PNG, "image/png");
    const prompt = buildTicketPrompt(
      {
        id: "T-1",
        title: "Match the screenshot",
        goal: "The dialog looks like the picture.",
        out_of_scope: "",
        acceptance: "The dialog matches.",
        likely_files: [],
        verify: [],
        attachments: [saved.path],
        state: "todo",
        profile: null,
        blocker_kind: null,
        blocker_reason: null,
        blocker_unblock: null,
        created_at: "2026-01-01T00:00:00.000Z",
        updated_at: "2026-01-01T00:00:00.000Z",
        confirmed_at: null,
      },
      { number: 1, of: 1 },
      [],
      absoluteAttachments(root, [saved.path]),
    );
    expect(prompt).toContain(join(root, saved.path));
    expect(prompt).toContain("Read the screenshots before you start");
  });
});

function setup() {
  const root = tempDir();
  const db = new ZelioDb(":memory:");
  const token = generateToken();
  const seen: { attachments: string[]; images: { data: string }[] } = {
    attachments: [],
    images: [],
  };
  const app = createApp({
    db,
    token,
    port: PORT,
    repoRoot: root,
    plan: async (
      _messages,
      _brief,
      _draft,
      _board,
      _onStatus,
      _handoff,
      _mode,
      _stats,
      attachments = [],
      images = [],
    ) => {
      seen.attachments = attachments;
      seen.images = images;
      return { reply: "ok", questions: [], cards: [] };
    },
  });
  return { root, db, token, app, seen };
}

const headers = (token: string, type = "application/json") => ({
  host: HOST,
  origin: ORIGIN,
  "x-zelio-token": token,
  "content-type": type,
});

describe("the harness prompt record", () => {
  it("carries the images next to the text, not only a path in the prose", async () => {
    const root = tempDir();
    const saved = await saveAttachment(root, PNG, "image/png");
    const harness = join(root, "fake-pi.sh");
    writeFileSync(
      harness,
      '#!/bin/sh\nIFS= read -r line\nprintf \'%s\\n\' "$line" > capture.jsonl\nprintf \'%s\\n\' \'{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"ok"}}\'\nprintf \'%s\\n\' \'{"type":"agent_settled"}\'\n',
      { mode: 0o755 },
    );

    await runOrchestrator({
      repoRoot: root,
      messages: [{ role: "user", content: "copy this screen" }],
      command: harness,
      timeoutMs: 20_000,
      attachments: [saved.path],
      images: await readAttachmentImages(root, [saved.path]),
    });

    const record = JSON.parse(readFileSync(join(root, "capture.jsonl"), "utf8")) as {
      type: string;
      message: string;
      images: { type: string; data: string; mimeType: string }[];
    };
    expect(record.type).toBe("prompt");
    expect(record.images).toEqual([
      { type: "image", data: Buffer.from(PNG).toString("base64"), mimeType: "image/png" },
    ]);
    expect(record.message).toContain(join(root, saved.path));
  });
});

describe("the upload and ticket routes", () => {
  it("stores a real image and refuses bytes that are not one", async () => {
    const { root, token, app } = setup();

    const good = await app.request(`http://${HOST}/api/attachments`, {
      method: "POST",
      headers: headers(token, "image/png"),
      body: PNG,
    });
    expect(good.status).toBe(201);
    const { attachment } = (await good.json()) as {
      attachment: { path: string; mimeType: string; bytes: number };
    };
    expect(attachment.mimeType).toBe("image/png");
    expect(readFileSync(join(root, attachment.path)).length).toBe(PNG.length);

    const fake = await app.request(`http://${HOST}/api/attachments`, {
      method: "POST",
      headers: headers(token, "image/png"),
      body: TEXT,
    });
    expect(fake.status).toBe(415);

    const lied = await app.request(`http://${HOST}/api/attachments`, {
      method: "POST",
      headers: headers(token, "text/plain"),
      body: PNG,
    });
    expect(lied.status).toBe(415);
  });

  it("refuses an upload before reading a body it already knows is too big", async () => {
    const { token, app } = setup();
    const response = await app.request(`http://${HOST}/api/attachments`, {
      method: "POST",
      headers: {
        ...headers(token, "image/png"),
        "content-length": String(MAX_IMAGE_BYTES + 1),
      },
      body: PNG,
    });
    expect(response.status).toBe(413);
  });

  it("sends the images with the new-task turn and keeps the paths on the ticket", async () => {
    const { token, app, seen } = setup();
    const uploaded = await app.request(`http://${HOST}/api/attachments`, {
      method: "POST",
      headers: headers(token, "image/png"),
      body: PNG,
    });
    const { attachment } = (await uploaded.json()) as { attachment: { path: string } };

    const intent = await app.request(`http://${HOST}/api/orchestrator/intent`, {
      method: "POST",
      headers: headers(token),
      body: JSON.stringify({ text: "copy this screen", attachments: [attachment.path] }),
    });
    expect(intent.status).toBe(200);
    expect(seen.attachments).toEqual([attachment.path]);
    expect(seen.images).toEqual([
      { type: "image", data: Buffer.from(PNG).toString("base64"), mimeType: "image/png" },
    ]);

    const created = await app.request(`http://${HOST}/api/tickets`, {
      method: "POST",
      headers: headers(token),
      body: JSON.stringify({
        title: "Copy the screen",
        goal: "Looks like the picture",
        out_of_scope: "Other screens",
        acceptance: "It matches",
        likely_files: ["src/web/App.tsx"],
        attachments: [attachment.path],
      }),
    });
    expect(created.status).toBe(201);
    const { ticket } = (await created.json()) as { ticket: { attachments: string[] } };
    expect(ticket.attachments).toEqual([attachment.path]);
  });

  it("deletes a screenshot a discarded plan never used", async () => {
    const { root, token, app } = setup();
    const uploaded = await app.request(`http://${HOST}/api/attachments`, {
      method: "POST",
      headers: headers(token, "image/png"),
      body: PNG,
    });
    const { attachment } = (await uploaded.json()) as { attachment: { path: string } };

    const dropped = await app.request(`http://${HOST}/api/attachments`, {
      method: "DELETE",
      headers: headers(token),
      body: JSON.stringify({ paths: [attachment.path] }),
    });
    expect(dropped.status).toBe(200);
    await expect(readFile(join(root, attachment.path))).rejects.toThrow();

    const hostile = await app.request(`http://${HOST}/api/attachments`, {
      method: "DELETE",
      headers: headers(token),
      body: JSON.stringify({ paths: ["../../.ssh/id_rsa.png"] }),
    });
    expect(hostile.status).toBe(400);
  });

  it("refuses a ticket naming an attachment the board did not write", async () => {
    const { token, app } = setup();
    const response = await app.request(`http://${HOST}/api/tickets`, {
      method: "POST",
      headers: headers(token),
      body: JSON.stringify({
        title: "Do something",
        attachments: ["../../etc/passwd.png"],
      }),
    });
    expect(response.status).toBe(400);
  });
});
