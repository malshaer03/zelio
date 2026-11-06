import { useState } from "react";

import { extractToken, saveToken } from "../lib/api";
import { isCoarsePointer } from "../lib/pointer";

/**
 * Shown when this tab has no token, or when the one it has is rejected. Without
 * it the board is a 401 wall with no way back other than finding the terminal.
 */
export function TokenGate({
  expired,
  onToken,
}: {
  expired?: boolean;
  onToken: (token: string) => void;
}) {
  const [value, setValue] = useState("");
  const [invalid, setInvalid] = useState(false);

  return (
    <div className="grid h-full place-items-center p-6">
      <form
        className="w-full max-w-md space-y-3 rounded-lg border border-line bg-surface p-6"
        onSubmit={(event) => {
          event.preventDefault();
          const token = extractToken(value);
          if (!token) {
            setInvalid(true);
            return;
          }
          saveToken(token);
          onToken(token);
        }}
      >
        <h1 className="text-[18px] font-semibold text-ink">Paste your board URL</h1>
        <p className="text-[14px] leading-relaxed text-ink-soft">
          {expired ? "That token was rejected." : "This tab has no token yet."} Run{" "}
          <code className="rounded bg-picked px-1 py-0.5 text-[13px]">zelio</code> in your repo and
          paste the URL it prints — the whole URL works, not just the token.
        </p>

        <input
          // The gate is the first screen at a new address; a phone should read
          // it before the keyboard covers it.
          autoFocus={!isCoarsePointer()}
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            setInvalid(false);
          }}
          placeholder="http://127.0.0.1:7400/?t=…"
          className="w-full rounded-md border border-line bg-surface px-3 py-2 text-[14px] text-ink outline-none focus:border-ink-faint"
        />

        {invalid && <p className="text-[13px] text-danger-ink">Nothing to use in that.</p>}

        <button
          type="submit"
          className="w-full rounded-md bg-ink px-3 py-2 text-[14px] font-medium text-canvas"
        >
          Open board
        </button>
      </form>
    </div>
  );
}
