import type { AttachmentImage } from "../attachments.js";
import type { ThinkingLevel } from "../run/thinking.js";
import type { AgentEvent } from "../run/types.js";

/**
 * One planner turn's inputs. The harness owns the flags; the core owns the
 * prompt, the model and the budget.
 */
export interface PlannerRequest {
  cwd: string;
  systemPrompt: string;
  prompt: string;
  id: string;
  model?: string;
  thinking?: ThinkingLevel;
  images?: AttachmentImage[];
  timeoutMs: number;
  /** Intake is a single tool-free model turn. */
  noTools?: boolean;
}

/**
 * The normalized conversation the planner loop drives. Steering, interrupting
 * and a follow-up prompt are commands on the same conversation; a harness that
 * cannot support one of them must degrade in the loop rather than in a branch
 * on its id.
 */
export interface PlannerSession {
  events: AsyncIterable<AgentEvent>;
  steer(text: string): void;
  interrupt(): void;
  prompt(text: string): void;
  close(): void;
  abort(): void;
  readonly aborted: boolean;
}

export type PlannerFactory = (request: PlannerRequest) => PlannerSession;
