import { execFileSync } from "node:child_process";
import { basename, dirname } from "node:path";

import { Box, render, Text, useInput } from "ink";
import { useRef, useState } from "react";

import { isRepo, listFolder, tildePath, type FolderEntry } from "../repo/locate.js";

/** Rows the folder list shows at once. */
const VISIBLE_ROWS = 12;

/** Letters typed within this window build one prefix, as in Finder. */
const TYPEAHEAD_MS = 800;

/** Longer than Ink's render throttle, so the last frame reaches the screen. */
const FLUSH_MS = 100;

export type Row = { kind: "entry"; entry: FolderEntry } | { kind: "self"; path: string };

export interface RepoPickerProps {
  start: string;
  /** Lines above the list: why the picker is showing. */
  notice: string[];
  /** Shown first instead of `start`'s folders, e.g. the repos nested in a parent repo. */
  initialEntries?: FolderEntry[];
  list?: (dir: string) => FolderEntry[];
  /** Runs `git init` in a folder; throws on failure. */
  init?: (dir: string) => void;
  onPick: (root: string) => void;
  onAbort: () => void;
}

function rowsFor(dir: string, entries: FolderEntry[]): Row[] {
  const rows: Row[] = entries.map((entry) => ({ kind: "entry", entry }));
  if (isRepo(dir)) rows.push({ kind: "self", path: dir });
  return rows;
}

function hintFor(entry: FolderEntry): string {
  const parts: string[] = [];
  if (entry.repo) {
    parts.push(entry.branch ? `git · ${entry.branch}` : "git");
    if (entry.empty) parts.push("no commits");
  }
  if (entry.reposInside > 0) {
    parts.push(`${entry.reposInside} repo${entry.reposInside === 1 ? "" : "s"} inside`);
  }
  return parts.join(" · ");
}

/**
 * The row a typed prefix lands on: the first folder whose name starts with it.
 * One letter typed again ("zz") moves on to the next folder starting with it,
 * the way Finder cycles. Null when no row matches.
 */
export function jumpTarget(rows: Row[], from: number, prefix: string): number | null {
  const names = rows.map((row) => (row.kind === "entry" ? row.entry.name.toLowerCase() : null));
  const typed = prefix.toLowerCase();
  if (names.length === 0 || !typed) return null;
  const first = (needle: string): number | null => {
    const at = names.findIndex((name) => name?.startsWith(needle));
    return at < 0 ? null : at;
  };
  if (typed.length > 1 && [...typed].every((char) => char === typed[0])) {
    for (let step = 1; step <= names.length; step++) {
      const at = (from + step) % names.length;
      if (names[at]?.startsWith(typed[0]!)) return at;
    }
    return null;
  }
  return first(typed);
}

function gitInit(dir: string): void {
  execFileSync("git", ["init", "--quiet"], { cwd: dir, stdio: "ignore" });
}

export function RepoPicker({
  start,
  notice,
  initialEntries,
  list = listFolder,
  init = gitInit,
  onPick,
  onAbort,
}: RepoPickerProps) {
  const [view, setView] = useState(() => ({
    dir: start,
    rows: rowsFor(start, initialEntries ?? list(start)),
    index: 0,
    // The nested list is a shortlist; moving up or into a folder shows real listings.
    shortlist: initialEntries !== undefined,
  }));
  const [confirmInit, setConfirmInit] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Keys can arrive faster than React commits; read the latest view from a ref.
  const viewRef = useRef(view);
  viewRef.current = view;
  const typeahead = useRef({ text: "", at: 0 });

  const go = (dir: string, focusName?: string): void => {
    const rows = rowsFor(dir, list(dir));
    const found = focusName
      ? rows.findIndex((row) => row.kind === "entry" && row.entry.name === focusName)
      : -1;
    const next = { dir, rows, index: Math.max(0, found), shortlist: false };
    typeahead.current = { text: "", at: 0 };
    viewRef.current = next;
    setView(next);
    setError(null);
  };

  const focus = (index: number): void => {
    const next = { ...viewRef.current, index };
    viewRef.current = next;
    setView(next);
  };

  useInput((input, key) => {
    const current = viewRef.current;
    if (confirmInit) {
      if (input === "y" || input === "Y") {
        setConfirmInit(false);
        try {
          init(current.dir);
          onPick(current.dir);
        } catch (failure) {
          setError(`git init failed: ${failure instanceof Error ? failure.message : "unknown"}`);
        }
      } else if (input === "n" || input === "N" || key.escape || key.return) {
        setConfirmInit(false);
      }
      return;
    }
    if ((key.ctrl && input === "c") || key.escape) {
      onAbort();
      return;
    }
    const count = current.rows.length;
    if (key.upArrow && count > 0) {
      focus((current.index - 1 + count) % count);
      return;
    }
    if (key.downArrow && count > 0) {
      focus((current.index + 1) % count);
      return;
    }
    if (key.leftArrow || key.backspace || key.delete) {
      const parent = dirname(current.dir);
      // From the nested shortlist, "back" is the parent repo's own listing.
      if (current.shortlist) go(current.dir);
      else if (parent !== current.dir) go(parent, basename(current.dir));
      return;
    }
    if (key.ctrl && input === "g") {
      if (!isRepo(current.dir)) setConfirmInit(true);
      return;
    }
    // Any other printable key jumps to the folder whose name starts with it.
    if (input.length === 1 && !key.ctrl && !key.meta && /[\p{L}\p{N}._ -]/u.test(input)) {
      const now = Date.now();
      const fresh = now - typeahead.current.at > TYPEAHEAD_MS;
      const joined = (fresh ? "" : typeahead.current.text) + input;
      // A prefix that matches nothing starts over from the letter just typed.
      const text = jumpTarget(current.rows, current.index, joined) === null ? input : joined;
      typeahead.current = { text, at: now };
      const target = jumpTarget(current.rows, current.index, text);
      if (target !== null) focus(target);
      return;
    }
    const row = current.rows[current.index];
    if (!row) return;
    if (key.rightArrow) {
      if (row.kind === "entry") go(row.entry.path);
      return;
    }
    if (key.return) {
      if (row.kind === "self") onPick(row.path);
      else if (row.entry.repo) onPick(row.entry.path);
      else go(row.entry.path);
    }
  });

  const { dir, rows, index } = view;
  const start0 = Math.max(
    0,
    Math.min(index - Math.floor(VISIBLE_ROWS / 2), rows.length - VISIBLE_ROWS),
  );
  const end = Math.min(rows.length, start0 + VISIBLE_ROWS);

  return (
    <Box flexDirection="column">
      {notice.map((line, i) => (
        <Text key={i} bold={i === 0} color={i === 0 ? "yellow" : undefined}>
          {line}
        </Text>
      ))}
      <Text> </Text>
      <Text dimColor>{tildePath(dir)}</Text>
      {rows.length === 0 ? <Text dimColor>{"  (no folders here)"}</Text> : null}
      {start0 > 0 ? <Text dimColor>{"  ↑ " + start0 + " more"}</Text> : null}
      {rows.slice(start0, end).map((row, offset) => {
        const focused = start0 + offset === index;
        const label =
          row.kind === "self"
            ? `◆ Use ${basename(row.path)} itself`
            : row.entry.repo
              ? `◆ ${row.entry.name}`
              : `▸ ${row.entry.name}/`;
        const hint = row.kind === "entry" ? hintFor(row.entry) : "";
        const warn = row.kind === "entry" && row.entry.repo && row.entry.reposInside > 0;
        return (
          <Box key={start0 + offset}>
            <Text color={focused ? "cyan" : undefined}>{focused ? "❯ " : "  "}</Text>
            <Text
              bold={focused}
              color={row.kind === "entry" && row.entry.repo ? "green" : undefined}
            >
              {label}
            </Text>
            {hint ? <Text dimColor>{"  " + hint}</Text> : null}
            {warn ? <Text color="yellow">{"  ⚠"}</Text> : null}
          </Box>
        );
      })}
      {end < rows.length ? <Text dimColor>{"  ↓ " + (rows.length - end) + " more"}</Text> : null}
      <Text> </Text>
      {confirmInit ? (
        <Text>
          <Text bold>Run git init in {tildePath(dir)}?</Text> <Text dimColor>[y/N]</Text>
        </Text>
      ) : (
        <Text dimColor>
          ↑↓ move · type to jump · Enter open repo / go in · → inside · ← back
          {isRepo(dir) ? "" : " · ^G git init here"} · Esc quit
        </Text>
      )}
      {error ? <Text color="red">{error}</Text> : null}
    </Box>
  );
}

export interface PickRepoOptions {
  start: string;
  notice: string[];
  initialEntries?: FolderEntry[];
  list?: (dir: string) => FolderEntry[];
  init?: (dir: string) => void;
  stdin?: NodeJS.ReadStream;
  stdout?: NodeJS.WriteStream;
  interactive?: boolean;
}

/** Shows the picker until a repo is chosen. Resolves null when the person quits. */
export async function pickRepo(options: PickRepoOptions): Promise<string | null> {
  const stdout = options.stdout ?? process.stdout;
  let settle: (root: string | null) => void = () => undefined;
  const chosen = new Promise<string | null>((resolve) => {
    settle = resolve;
  });
  let done = false;
  const finish = (root: string | null): void => {
    if (done) return;
    done = true;
    settle(root);
  };
  const instance = render(
    <RepoPicker
      start={options.start}
      notice={options.notice}
      initialEntries={options.initialEntries}
      list={options.list}
      init={options.init}
      onPick={(root) => finish(root)}
      onAbort={() => finish(null)}
    />,
    {
      stdin: options.stdin ?? process.stdin,
      stdout,
      exitOnCtrlC: false,
      patchConsole: false,
      ...(options.interactive === undefined ? {} : { interactive: options.interactive }),
    },
  );
  const root = await chosen;
  await new Promise<void>((resolve) => {
    setTimeout(resolve, FLUSH_MS);
  });
  instance.clear();
  instance.unmount();
  stdout.write(
    root
      ? `\n  ✔ Git repo detected: ${tildePath(root)}\n`
      : "\n  No repo chosen. Nothing started.\n",
  );
  return root;
}
