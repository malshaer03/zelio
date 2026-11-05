import { useRef, useState } from "react";
import { AtSign, Send } from "lucide-react";

import type { AgentProfile, Comment } from "../lib/api";
import { useBoardMode } from "../lib/board-mode";
import { cn } from "../lib/utils";

const MENTION_TAIL = /(?:^|\s)@([a-zA-Z0-9_-]*)$/;

/**
 * One field, one send button. Typing `@` opens the agents a comment can reach;
 * the person can keep typing, pick one, or send without a mention.
 */
export function CommentComposer({
  profiles,
  onSubmit,
}: {
  profiles: AgentProfile[];
  onSubmit: (text: string) => Promise<Comment>;
}) {
  const { canWrite } = useBoardMode();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const field = useRef<HTMLTextAreaElement>(null);

  const suggestions =
    query === null
      ? []
      : profiles.filter((profile) => profile.name.toLowerCase().startsWith(query)).slice(0, 6);

  const detect = (value: string, caret: number) => {
    const before = value.slice(0, caret);
    const match = before.match(MENTION_TAIL);
    setQuery(match ? (match[1] ?? "").toLowerCase() : null);
    setActive(0);
  };

  const insert = (name: string) => {
    const element = field.current;
    if (!element || query === null) return;
    const caret = element.selectionStart ?? text.length;
    const match = text.slice(0, caret).match(MENTION_TAIL);
    if (!match) return;
    const start = caret - (match[1]?.length ?? 0) - 1;
    const next = `${text.slice(0, start)}@${name} ${text.slice(caret)}`;
    const cursor = start + name.length + 2;
    setText(next);
    setQuery(null);
    window.requestAnimationFrame(() => {
      element.focus();
      element.setSelectionRange(cursor, cursor);
    });
  };

  const send = async () => {
    const message = text.trim();
    if (!message || busy || !canWrite) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(message);
      setText("");
      setQuery(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "the comment could not be sent");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="relative"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      {suggestions.length > 0 && (
        <div className="absolute bottom-full left-0 z-20 mb-1 w-full overflow-hidden rounded-lg border border-line bg-surface shadow-lg">
          {suggestions.map((profile, index) => (
            <button
              key={profile.name}
              type="button"
              onMouseDown={(event) => {
                event.preventDefault();
                insert(profile.name);
              }}
              className={cn(
                "flex w-full items-center gap-2 px-3 py-2 text-left text-[12.5px] transition-colors",
                index === active ? "bg-[#f5f5f5] text-ink" : "text-ink-soft hover:bg-[#fafafa]",
              )}
            >
              <AtSign className="size-3.5 shrink-0 text-ink-faint" />
              <span className="font-medium">@{profile.name}</span>
              <span className="ml-auto text-[10.5px] text-ink-faint">{profile.thinking}</span>
            </button>
          ))}
        </div>
      )}

      <div className="rounded-xl border border-line bg-white transition-colors focus-within:border-line-strong">
        <textarea
          ref={field}
          rows={2}
          value={text}
          maxLength={4_000}
          aria-label="Write a comment"
          placeholder="Write a comment…"
          onChange={(event) => {
            setText(event.target.value);
            detect(event.target.value, event.target.selectionStart ?? event.target.value.length);
          }}
          onClick={(event) => detect(text, event.currentTarget.selectionStart ?? 0)}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
              event.preventDefault();
              void send();
              return;
            }
            if (suggestions.length > 0) {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setActive((current) => (current + 1) % suggestions.length);
                return;
              }
              if (event.key === "ArrowUp") {
                event.preventDefault();
                setActive((current) => (current - 1 + suggestions.length) % suggestions.length);
                return;
              }
              if (event.key === "Enter" || event.key === "Tab") {
                event.preventDefault();
                const chosen = suggestions[active];
                if (chosen) insert(chosen.name);
                return;
              }
              if (event.key === "Escape") {
                event.preventDefault();
                setQuery(null);
                return;
              }
            }
            if (event.key === "Escape" && query !== null) setQuery(null);
          }}
          className="block max-h-40 min-h-[58px] w-full resize-none bg-transparent px-3 pt-2.5 text-[13px] leading-relaxed text-ink outline-none placeholder:text-ink-faint"
        />
        <div className="flex items-center gap-2 px-3 pb-2">
          <span className="text-[11px] text-ink-faint">@developer or @reviewer to mention</span>
          <button
            type="submit"
            disabled={busy || !text.trim() || !canWrite}
            className="ml-auto flex min-h-9 items-center gap-1.5 rounded-lg bg-ink px-2.5 py-1.5 text-[12px] font-medium text-white transition-opacity disabled:opacity-30"
          >
            <Send className="size-3.5" strokeWidth={2} />
            {busy ? "Sending…" : "Send"}
          </button>
        </div>
      </div>

      {!canWrite ? (
        <p className="mt-1.5 text-[11.5px] text-amber-800">
          The Mac is offline. This draft is kept; sending is disabled until it returns.
        </p>
      ) : null}
      {error && <p className="mt-1.5 text-[11.5px] text-red-700">{error}</p>}
    </form>
  );
}
