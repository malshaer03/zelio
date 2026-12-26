import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";

const PORT = 7403;
const HOST = `127.0.0.1:${PORT}`;
const FIXTURE = fileURLToPath(new URL("./fixtures/fake-pi-error.mjs", import.meta.url));

describe("a provider error behind an empty turn", () => {
  it("surfaces the provider's error instead of 'returned nothing'", async () => {
    const db = new ZelioDb(":memory:");
    const token = generateToken();
    const app = createApp({ db, token, port: PORT, harness: FIXTURE });

    const response = await app.request(`http://${HOST}/api/orchestrator/messages`, {
      method: "POST",
      headers: { host: HOST, "x-zelio-token": token, "content-type": "application/json" },
      body: JSON.stringify({ text: "hi" }),
    });

    expect(response.status).not.toBe(200);
    const body = (await response.json()) as { error?: string };
    expect(body.error).toContain("402");
    expect(body.error).toContain("Insufficient Balance");
    expect(body.error).not.toContain("returned nothing");

    const [recorded] = db.listPlannerTurns(1);
    expect(recorded?.ok).toBe(false);
    expect(recorded?.error).toContain("402");
  });
});
