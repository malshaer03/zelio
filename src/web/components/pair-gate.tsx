import { useEffect, useState } from "react";
import { Smartphone } from "lucide-react";

/**
 * The one screen a phone sees before it has a session.
 *
 * A one-time code arrives in the URL fragment, is posted to the Worker, and is
 * replaced by an HttpOnly cookie. The code is never shown back to the page and
 * the device token is never in JavaScript. A failed or expired code is an
 * honest dead end: ask the Mac for a fresh QR.
 */

export interface PairTarget {
  boardId: string;
  code: string;
}

export function readPairTarget(hash = window.location.hash): PairTarget | null {
  const raw = hash.replace(/^#\/?/, "");
  if (!raw.startsWith("pair?")) return null;
  const params = new URLSearchParams(raw.slice("pair?".length));
  const boardId = params.get("board") ?? "";
  const code = params.get("code") ?? "";
  return boardId && code ? { boardId, code } : null;
}

type State = "pairing" | "failed" | "idle";

export function PairGate({ expired }: { expired: boolean }) {
  const [target] = useState<PairTarget | null>(() =>
    typeof window === "undefined" ? null : readPairTarget(),
  );
  const [state, setState] = useState<State>(target ? "pairing" : "idle");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!target) return;
    let live = true;

    fetch("/api/pair", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(target),
    })
      .then(async (response) => {
        if (!response.ok) {
          const body = (await response.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error ?? "That pairing code is no longer valid.");
        }
        if (!live) return;
        // The code is gone from the URL and the cookie is the only credential.
        window.history.replaceState({}, "", window.location.pathname);
        window.location.reload();
      })
      .catch((cause: unknown) => {
        if (!live) return;
        setState("failed");
        setError(cause instanceof Error ? cause.message : "Could not pair this phone.");
      });

    return () => {
      live = false;
    };
  }, [target]);

  const title =
    state === "pairing"
      ? "Pairing this phone…"
      : state === "failed"
        ? "That code did not work"
        : expired
          ? "This phone was unpaired"
          : "Pair this phone";

  const body =
    state === "pairing"
      ? "One moment while the Mac hands over a device session."
      : state === "failed"
        ? (error ?? "Ask your Mac for a fresh QR code.")
        : expired
          ? "The Mac revoked this device. Scan a fresh QR from the board."
          : "On the Mac, open the board and choose Pair phone. Scan the QR it shows.";

  return (
    <div className="grid h-full place-items-center p-6">
      <div className="w-full max-w-md rounded-2xl border border-line bg-surface p-6 text-center">
        <div className="mx-auto grid size-12 place-items-center rounded-full bg-muted-strong text-ink-soft">
          <Smartphone className="size-5" />
        </div>
        <h1 className="mt-4 text-[18px] font-semibold text-ink">{title}</h1>
        <p className="mt-2 text-[14px] leading-relaxed text-ink-soft">{body}</p>

        {state === "failed" ? (
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-5 w-full rounded-md border border-line bg-surface px-3 py-2 text-[14px] font-medium text-ink"
          >
            Try again
          </button>
        ) : null}

        <p className="mt-5 text-[11px] leading-relaxed text-ink-faint">
          This phone never holds the Mac's shell token. The session is an HttpOnly cookie the Worker
          can revoke.
        </p>
      </div>
    </div>
  );
}
