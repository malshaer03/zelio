import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";
import { isPage } from "../src/web/lib/pages.js";
import { Sidebar } from "../src/web/components/sidebar.js";

const PORT = 7450;
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://127.0.0.1:${PORT}`;

const made: string[] = [];

function tempDir(prefix = "zelio-profiles-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}

afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup(path = ":memory:") {
  const db = new ZelioDb(path);
  const token = generateToken();
  return { db, token, app: createApp({ db, token, port: PORT }) };
}

function request(
  app: ReturnType<typeof createApp>,
  token: string,
  path: string,
  init: { method?: string; body?: unknown } = {},
) {
  return app.request(`http://${HOST}${path}`, {
    method: init.method ?? "GET",
    headers: {
      host: HOST,
      origin: ORIGIN,
      "x-zelio-token": token,
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
}

interface ProfileBody {
  name: string;
  model: string;
  harness: string;
  thinking: string;
  touchesRepo: boolean;
  extraPrompt: string;
}

async function profilesOf(
  app: ReturnType<typeof createApp>,
  token: string,
): Promise<ProfileBody[]> {
  const response = await request(app, token, "/api/profiles");
  expect(response.status).toBe(200);
  return ((await response.json()) as { profiles: ProfileBody[] }).profiles;
}

describe("stored agent profiles", () => {
  it("seeds the four agents with their thinking levels", async () => {
    const { app, token } = setup();
    const profiles = await profilesOf(app, token);

    expect(profiles.map((profile) => profile.name)).toEqual([
      "developer",
      "reviewer",
      "tester",
      "assistant",
    ]);
    expect(profiles.map((profile) => profile.thinking)).toEqual(["low", "high", "low", "low"]);
    for (const profile of profiles) {
      expect(profile.model).toBe("");
      expect(profile.harness).toBe("");
      expect(profile.extraPrompt).toBe("");
      expect(typeof profile.touchesRepo).toBe("boolean");
    }
    expect(profiles.find((profile) => profile.name === "developer")?.touchesRepo).toBe(true);
    expect(profiles.find((profile) => profile.name === "reviewer")?.touchesRepo).toBe(false);
  });

  it("keeps an edit across a restart and resets to the seed rows", async () => {
    const file = join(tempDir(), "zelio.db");
    const first = setup(file);
    const saved = await request(first.app, first.token, "/api/profiles/reviewer", {
      method: "PUT",
      body: {
        thinking: "max",
        model: "claude-sonnet-4",
        harness: "my-harness",
        extraPrompt: "Read the migration order first.",
      },
    });
    expect(saved.status).toBe(200);
    expect(((await saved.json()) as { profile: ProfileBody }).profile).toMatchObject({
      name: "reviewer",
      thinking: "max",
      model: "claude-sonnet-4",
      harness: "my-harness",
      extraPrompt: "Read the migration order first.",
      touchesRepo: false,
    });
    first.db.close();

    // The same file, a new server: the stored row is what GET returns.
    const second = setup(file);
    const reopened = await profilesOf(second.app, second.token);
    expect(reopened.find((profile) => profile.name === "reviewer")).toMatchObject({
      thinking: "max",
      model: "claude-sonnet-4",
      harness: "my-harness",
    });

    const reset = await request(second.app, second.token, "/api/profiles/reset", {
      method: "POST",
    });
    expect(reset.status).toBe(200);
    const restored = ((await reset.json()) as { profiles: ProfileBody[] }).profiles;
    expect(restored.map((profile) => profile.name)).toEqual([
      "developer",
      "reviewer",
      "tester",
      "assistant",
    ]);
    expect(restored.find((profile) => profile.name === "reviewer")).toMatchObject({
      thinking: "high",
      model: "",
      harness: "",
      extraPrompt: "",
    });
    second.db.close();
  });

  it("keeps inherited harnesses empty across repeated restarts and preserves explicit Pi", async () => {
    const file = join(tempDir(), "zelio.db");
    const first = setup(file);
    const saved = await Promise.all(
      ["developer", "reviewer"].map((name) =>
        request(first.app, first.token, `/api/profiles/${name}`, {
          method: "PUT",
          body: { model: "haiku", harness: "" },
        }),
      ),
    );
    expect(saved.map((response) => response.status)).toEqual([200, 200]);
    const pi = await request(first.app, first.token, "/api/profiles/tester", {
      method: "PUT",
      body: { model: "pi-model", harness: "pi" },
    });
    expect(pi.status).toBe(200);
    first.db.close();

    const assertReopenedProfiles = async () => {
      const reopened = setup(file);
      const profiles = await profilesOf(reopened.app, reopened.token);
      expect(profiles.find((profile) => profile.name === "developer")).toMatchObject({
        model: "haiku",
        harness: "",
      });
      expect(profiles.find((profile) => profile.name === "reviewer")).toMatchObject({
        model: "haiku",
        harness: "",
      });
      expect(profiles.find((profile) => profile.name === "tester")).toMatchObject({
        model: "pi-model",
        harness: "pi",
      });
      reopened.db.close();
    };
    await assertReopenedProfiles();
    await assertReopenedProfiles();
  });

  it("refuses a thinking level pi does not have", async () => {
    const { app, token } = setup();
    const response = await request(app, token, "/api/profiles/developer", {
      method: "PUT",
      body: { thinking: "medium-rare" },
    });
    expect(response.status).toBe(400);
    expect((await profilesOf(app, token))[0]?.thinking).toBe("low");
  });
});

describe("discovering a harness's models", () => {
  it("returns the ids the harness printed", async () => {
    const dir = tempDir();
    const harness = join(dir, "list-models");
    writeFileSync(harness, '#!/bin/sh\nprintf "claude-sonnet-4\\nclaude-haiku-4\\n"\n');
    chmodSync(harness, 0o755);
    const { app, token } = setup();

    const response = await request(
      app,
      token,
      `/api/agent-models?harness=${encodeURIComponent(harness)}`,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      harness,
      models: ["claude-sonnet-4", "claude-haiku-4"],
      // Nothing is hidden on a fresh board; Providers hides models per harness.
      hiddenModels: [],
      error: null,
      defaultModel: null,
    });
  });

  it("returns qualified Pi model IDs through the discovery endpoint", async () => {
    const harness = join(tempDir(), "pi");
    writeFileSync(
      harness,
      [
        "#!/bin/sh",
        '[ "$1" = "--list-models" ] || exit 1',
        "printf '%s\\n' 'provider model context max-out thinking images' 'deepseek deepseek-flash 1M 384K yes yes' 'deepseek deepseek-v4-pro 1M 384K yes no' 'google gemini-2.5-pro 1M 65.5K yes yes'",
        "",
      ].join("\n"),
    );
    chmodSync(harness, 0o755);
    // Pi's default comes from its settings file; point it at an empty dir so
    // the person's own ~/.pi settings do not leak into the answer.
    vi.stubEnv("PI_CODING_AGENT_DIR", tempDir());
    const { app, token } = setup();
    const response = await request(
      app,
      token,
      `/api/agent-models?harness=${encodeURIComponent(harness)}`,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      harness,
      models: ["deepseek/deepseek-flash", "deepseek/deepseek-v4-pro", "google/gemini-2.5-pro"],
      hiddenModels: [],
      error: null,
      defaultModel: null,
    });
  });

  it("reports an error payload instead of throwing when the harness is missing", async () => {
    const missing = join(tempDir(), "not-a-harness");
    const previous = process.env.ZELIO_HARNESS;
    process.env.ZELIO_HARNESS = missing;
    try {
      const { app, token } = setup();
      const response = await request(app, token, "/api/agent-models");
      // A broken harness is data the page can show, not a server failure.
      expect(response.status).toBe(200);
      const body = (await response.json()) as { models: string[]; error: string | null };
      expect(body.models).toEqual([]);
      expect(body.error).toContain("ENOENT");
    } finally {
      if (previous === undefined) delete process.env.ZELIO_HARNESS;
      else process.env.ZELIO_HARNESS = previous;
    }
  });
});

describe("agent navigation", () => {
  it("has no standalone Agents page or sidebar item", () => {
    expect(isPage("agents")).toBe(false);
    const html = renderToStaticMarkup(
      createElement(Sidebar, { page: "board", onNavigate: () => undefined, connected: true }),
    );
    expect(html).not.toContain('aria-label="Agents"');
  });
});
