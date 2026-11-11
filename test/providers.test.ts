// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvidersPage, type ProvidersApi } from "../src/web/components/providers.js";
import type { ProviderStatus } from "../src/web/lib/api.js";

const rows: ProviderStatus[] = [
  {
    id: "pi",
    label: "pi",
    installed: true,
    version: "1",
    authenticated: false,
    method: null,
    providers: { anthropic: false, "openai-codex": false },
    error: "Not connected",
  },
  {
    id: "codex",
    label: "Codex",
    installed: false,
    version: null,
    authenticated: false,
    method: null,
    error: null,
  },
  {
    id: "claude",
    label: "Claude Code",
    installed: true,
    version: "2",
    authenticated: false,
    method: null,
    error: "Not connected",
  },
];
let root: Root;
let host: HTMLDivElement;
function mount(api: ProvidersApi) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(createElement(ProvidersPage, { api, onLogin: vi.fn() })));
}
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

const click = async (name: string) => {
  const button = [...host.querySelectorAll("button")].find((item) =>
    item.textContent?.includes(name),
  );
  if (!button) throw new Error(`missing ${name}`);
  await act(async () => {
    button.click();
    await Promise.resolve();
    await Promise.resolve();
  });
};

describe("Providers page", () => {
  it("shows each tool's installation/authentication state and dispatches native method choices", async () => {
    const providerLogin = vi.fn().mockResolvedValue({ id: "session" });
    const api: ProvidersApi = { providers: vi.fn().mockResolvedValue(rows), providerLogin };
    mount(api);
    await act(async () => {
      await Promise.resolve();
    });
    expect(host.textContent).toContain("Not installed");
    expect(host.textContent).toContain("Anthropic: Not connected");
    await click("Subscription account");
    expect(providerLogin).toHaveBeenCalledWith("claude", "account");
    await click("Connect OpenAI/Codex");
    expect(providerLogin).toHaveBeenCalledWith("pi", "openai-codex");
  });

  it("explains a failed launch and permits retry without showing Connected", async () => {
    const providerLogin = vi.fn().mockRejectedValue(new Error("could not launch native login"));
    const api: ProvidersApi = { providers: vi.fn().mockResolvedValue(rows), providerLogin };
    mount(api);
    await act(async () => {
      await Promise.resolve();
    });
    await click("API key");
    expect(host.textContent).toContain("could not launch native login");
    expect(host.textContent).toContain("Retry");
    expect(host.textContent).not.toContain("Connected ·");
    await click("API key");
    expect(providerLogin).toHaveBeenCalledTimes(2);
  });
});
