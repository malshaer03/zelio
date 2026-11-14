/**
 * The contract between a ticket's agent process and the board. Runtime events
 * are observations, not status: the agent still has to move its own ticket.
 */
export type AgentEvent =
  | { type: "text"; text: string }
  | { type: "tool_start"; tool: string; args: unknown; label: string; callId?: string }
  | { type: "tool_output"; tool: string; text: string; callId?: string }
  | { type: "tool_end"; tool: string; isError: boolean; callId?: string }
  /**
   * What one completed message cost, as the harness reported it. A run with no
   * usage records no event at all; nothing is estimated from prompt size. The
   * cost is null when the harness reported tokens without a price.
   */
  | { type: "usage"; input: number; output: number; cost: number | null }
  /**
   * The session id the harness created. A runtime that seeds its own id before
   * the process starts does not emit this; a server-created thread does.
   */
  | { type: "session"; id: string }
  | { type: "settled" }
  | { type: "exit"; code: number | null; stderr: string; timedOut: boolean; spawnError?: boolean };

export interface VerificationOutcome {
  command: string;
  outcome: "passed" | "failed" | "skipped" | "not_run";
  acceptance: "verified" | "unverified";
}

export interface AgentRun {
  readonly events: AsyncIterable<AgentEvent>;
  readonly aborted: boolean;
  abort(): void;
  /** Queue a message in the current harness turn when the adapter supports it. */
  sendMessage?(text: string): Promise<boolean>;
}

import type { ThinkingLevel } from "./thinking.js";
import type { WorkflowRunSummary } from "./workflow.js";

export interface AgentSpawnOptions {
  /** Extra environment for the process; never include secrets in the prompt. */
  env?: Record<string, string>;
  /** The profile's thinking level, when the runtime supports one. */
  thinking?: ThinkingLevel;
  /** The profile's model id, when it names one. */
  model?: string;
  /** The profile's harness command, overriding the runtime's default. */
  command?: string;
  /** Run without write access. The harness maps this to its own sandbox. */
  readOnly?: boolean;
  /** Allow the harness's native skill loader for this run. Defaults to false. */
  nativeSkills?: boolean;
  /** Exact tools the run may use, overriding the adapter's default set. */
  tools?: readonly string[];
  /** Overrides the runtime's default system prompt for this run. */
  systemPrompt?: string;
  /** Load the developer shell guard extension for this run. */
  shellGuard?: boolean;
  /** Expose the run-scoped report_result tool in adapters that support it. */
  reporting?: boolean;
  /**
   * After a normal idle turn, return a prompt to continue in the same process/session.
   * The hook may be async (for example, to run check commands first); the session
   * stays open until it resolves. A rejection counts as "no continuation".
   */
  continuationPrompt?: () => string | undefined | Promise<string | undefined>;
  /**
   * The harness session to open. Passing the id a killed run used is what
   * turns a restart into a continuation instead of a fresh briefing.
   */
  sessionId?: string;
  /** Where the harness keeps session files, so they stay with the board. */
  sessionDir?: string;
}

export interface AgentRuntime {
  /** True when the harness creates the session id and reports it later. */
  sessionIdFromHarness?(command?: string): boolean;
  /**
   * Repository instruction files the harness reads into the session itself.
   * The board leaves them out of its own prompt so the run does not read the
   * same file twice; it still says where they stand against the board rules.
   */
  instructionFilesFromHarness?(command?: string): readonly string[];
  spawn(cwd: string, prompt: string, options?: AgentSpawnOptions): AgentRun;
}

export type RunPhase = "running" | "done" | "failed" | "cancelled" | "stalled";
export type DeveloperExecutionPhase = "inspect" | "implement" | "validate" | "finish";

export type ActionState = "running" | "done" | "failed" | "timed_out" | "cancelled";

/**
 * One tool call the agent made, as a row the person can fold open. The label is
 * the sentence the harness already produced; `name` and `detail` split it for a
 * trace where the tool and its subject line sit in their own columns.
 *
 * `output` is evidence, not a log: only a failed call keeps it, because that is
 * the one place the raw text answers a question the label cannot.
 */
export interface AgentAction {
  id: string;
  /** Null is the gap between calls: the model is thinking, not running a tool. */
  tool: string | null;
  /** Short display name: Bash, Read, Grep, Think. */
  name: string;
  /** What the call touched: a command, a path, a query. May be empty. */
  detail: string;
  /** The harness-shaped one-liner, kept for titles and older consumers. */
  label: string;
  state: ActionState;
  startedAt: number;
  endedAt?: number;
  /** The tail of a failed call's output, bounded. Absent for every other state. */
  output?: string;
}

/**
 * One completed tool call of a run, as persisted for the whole run. Unlike
 * AgentAction, which is the bounded board trace, this keeps every call so a
 * manager pass can see repeats the trace has already dropped.
 */
export interface RunToolCall {
  seq: number;
  tool: string;
  /** What the call touched, clipped the same way as the trace row. */
  detail: string;
  /** The raw file path for read/edit/write-like tools; null otherwise. */
  path: string | null;
  state: "done" | "failed";
  /** True when the bash guard refused the command before it ran. */
  blocked: boolean;
  startedAt: number;
  endedAt: number;
  /** Only failed calls keep output: the tail, clipped to MAX_ACTION_OUTPUT. */
  output: string | null;
}

/**
 * Ephemeral activity for one running ticket. `done`, `failed`, `cancelled` and
 * `stalled` describe the run, never the ticket; only the agent (or a person)
 * moves the card itself.
 *
 * `stalled` means the process ended while its ticket still said `in_progress`:
 * the run is over and nothing is working on that card. It is the one end state
 * the board would otherwise get wrong, because the card keeps looking busy
 * after the thing doing the work is gone.
 */
export interface RunStatus {
  ticketId: string;
  runId: string;
  label: string;
  tool: string | null;
  startedAt: number;
  /** When the process ended, in ms. Absent while it is still running. */
  endedAt?: number;
  phase: RunPhase;
  /** Current developer execution phase, absent for reviewer/non-developer runs. */
  executionPhase?: DeveloperExecutionPhase;
  /** Which profile the run belongs to, so the UI can say who is looking. */
  profile?: string;
  /** Comment currently steering this run, when started or steered from a mention. */
  requestCommentId?: string;
  /** Which attempt this is, and how many the board will allow. */
  attempt?: number;
  attempts?: number;
  /** Last few lines of terminal-like activity, newest last. */
  tail?: string[];
  /** The bounded trace of tool calls, newest last. Ephemeral, like the run. */
  actions?: AgentAction[];
  error?: string | null;
  /**
   * Usage the harness has reported so far, refreshed while the run is in
   * flight. Absent until the first report: a missing count is not zero. The
   * cost rides along with the tokens because it is reported by the same
   * message, and is null when the harness priced nothing.
   */
  tokens?: { input: number; output: number; cost?: number | null };
  /**
   * The workflow this run was started with, snapshotted. Present only when the
   * person had configured one, so a board with no workflow looks exactly like
   * it did before workflows existed.
   */
  workflow?: WorkflowRunSummary;
}
