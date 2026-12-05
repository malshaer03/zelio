// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BoardError, type createApi } from "../src/web/lib/api.js";
import { PairPhoneDialog } from "../src/web/components/pair-phone.js";

type Api = ReturnType<typeof createApi>;

const URL_WITH_CODE = "http://127.0.0.1:7411/#/pair?board=b1&code=one-time-code";

function fakeApi(): Api {
  return {
    pairPhone: () =>
      Promise.resolve({
        url: URL_WITH_CODE,
        expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        qr: "data:image/png;base64,qr",
      }),
  } as unknown as Api;
}

/** The accessible name of a button, which is its label text here. */
const nameOf = (button: HTMLButtonElement) =>
  (button.getAttribute("aria-label") ?? button.textContent ?? "").trim();

const copyButton = () =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => nameOf(button) === "Copy link",
  );

const dialog = () => {
  const node = document.querySelector('[role="dialog"]');
  if (!node) throw new Error("the pair dialog did not render");
  return node as HTMLElement;
};

describe("the Pair your phone dialog", () => {
  let container: HTMLDivElement;
  let root: Root;
  let writeText: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() => {
      root.render(createElement(PairPhoneDialog, { api: fakeApi(), onClose: () => undefined }));
    });
    await vi.waitFor(() => expect(dialog().querySelector("img")).toBeTruthy());
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    Reflect.deleteProperty(navigator, "clipboard");
  });

  it("shows the QR full width with one Copy link button and no raw URL", () => {
    const qr = dialog().querySelector("img");
    expect(qr?.getAttribute("alt")).toBe("QR code for the phone board");
    expect(qr?.className).toContain("w-full");

    const copy = dialog().querySelectorAll("button");
    expect([...copy].filter((button) => nameOf(button) === "Copy link")).toHaveLength(1);

    expect(dialog().textContent).not.toContain(URL_WITH_CODE);
    expect(dialog().textContent).not.toContain("one-time-code");

    // The link is still explainable: the loopback warning and the expiry note.
    expect(dialog().textContent).toContain("ZELIO_API_URL");
    expect(dialog().textContent).toContain("one-time and lasts 10 minutes");
  });

  it("copies the link and then reads Copied", async () => {
    const button = copyButton();
    if (!button) throw new Error("no Copy link button");
    await act(async () => {
      button.click();
    });

    expect(writeText).toHaveBeenCalledWith(URL_WITH_CODE);
    await vi.waitFor(() => expect(copyButton()).toBeUndefined());
    expect([...dialog().querySelectorAll<HTMLButtonElement>("button")].map(nameOf)).toContain(
      "Copied",
    );
    expect(dialog().textContent).not.toContain(URL_WITH_CODE);
  });

  it("falls back to selectable link text when the clipboard rejects", async () => {
    writeText.mockImplementation(() => Promise.reject(new Error("blocked")));
    const button = copyButton();
    if (!button) throw new Error("no Copy link button");
    await act(async () => {
      button.click();
    });

    const url = await vi.waitFor(() => {
      const node = [...dialog().querySelectorAll("code")].find(
        (code) => code.textContent === URL_WITH_CODE,
      );
      if (!node) throw new Error("the link did not become visible");
      return node;
    });
    expect(url.textContent).toBe(URL_WITH_CODE);
    expect(url.className).toContain("select-all");

    // Whatever the dialog says, it never points at a link that is not on screen.
    if (dialog().textContent?.includes("Could not copy")) {
      expect(dialog().textContent).not.toContain("link above");
    }
  });
});

describe("the Pair your phone dialog on a signed-out board", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function render(api: Api) {
    act(() => {
      root.render(createElement(PairPhoneDialog, { api, onClose: () => undefined }));
    });
  }

  const signInButton = () =>
    [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => nameOf(button) === "Sign in to pair",
    );

  it("offers a sign-in, then shows the QR once the login and tunnel finish", async () => {
    let signedIn = false;
    const cloudSignIn = vi.fn(async () => {
      signedIn = true;
      return { status: "started" as const };
    });
    render({
      pairPhone: () =>
        signedIn
          ? Promise.resolve({
              url: URL_WITH_CODE,
              expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
              qr: "data:image/png;base64,qr",
            })
          : Promise.reject(new BoardError("Sign in to continue.", 409, { code: "signed_out" })),
      cloudSignIn,
    } as unknown as Api);

    await vi.waitFor(() => expect(signInButton()).toBeTruthy(), { timeout: 15_000 });
    expect(dialog().querySelector("img")).toBeNull();

    await act(async () => {
      signInButton()!.click();
    });
    expect(cloudSignIn).toHaveBeenCalledTimes(1);
    expect(dialog().querySelector("[data-pair-waiting]")).toBeTruthy();

    await vi.waitFor(() => expect(dialog().querySelector("img")).toBeTruthy(), {
      timeout: 15_000,
    });
    expect(dialog().querySelector("[data-pair-signed-out]")).toBeNull();
  });

  it("shows the plan message instead of waiting on a sign-in that cannot pair", async () => {
    render({
      pairPhone: () =>
        Promise.reject(new BoardError("Sign in to continue.", 409, { code: "signed_out" })),
      cloudSignIn: async () => ({ status: "plan_required", message: "No active Zelio plan." }),
    } as unknown as Api);

    await vi.waitFor(() => expect(signInButton()).toBeTruthy(), { timeout: 15_000 });
    await act(async () => {
      signInButton()!.click();
    });
    await vi.waitFor(() => expect(dialog().textContent).toContain("No active Zelio plan."), {
      timeout: 15_000,
    });
    expect(dialog().querySelector("[data-pair-waiting]")).toBeNull();
  });
});
