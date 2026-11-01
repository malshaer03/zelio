/**
 * The contract between a ticket's agent process and the board. Runtime events
 * are observations, not status: the agent still has to move its own ticket.
 */
export type AgentEvent =
  | { type: "text"; text: string }
  | { type: "tool_start"; tool: string; args: unknown; label: string }
  | { type: "tool_output"; tool: string; text: string }
  | { type: "tool_end"; tool: string; isError: boolean }
  | { type: "settled" }
  | { type: "exit"; code: number | null; stderr: string; timedOut: boolean };

export interface AgentRun {
  readonly events: AsyncIterable<AgentEvent>;
  readonly aborted: boolean;
  abort(): void;
}

export interface AgentSpawnOptions {
  /** Extra environment for the process; never include secrets in the prompt. */
  env?: Record<string, string>;
}

export interface AgentRuntime {
  spawn(cwd: string, prompt: string, options?: AgentSpawnOptions): AgentRun;
}

export type RunPhase = "running" | "done" | "failed" | "cancelled";

/**
 * Ephemeral activity for one running ticket. `done`, `failed` and `cancelled`
 * describe the run, never the ticket; only the agent (or a person) moves the
 * card itself.
 */
export interface RunStatus {
  ticketId: string;
  runId: string;
  label: string;
  tool: string | null;
  startedAt: number;
  phase: RunPhase;
  /** Last few lines of terminal-like activity, newest last. */
  tail?: string[];
  error?: string | null;
}
