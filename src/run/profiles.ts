import type { ThinkingLevel } from "./thinking.js";

/**
 * A profile is the reusable description of an agent: which thinking level it
 * runs at, and whether its work touches the repo. Profiles are still a small
 * hard-coded set; this is the shape a stored profile will grow into.
 */
export interface AgentProfile {
  /** Stable id stored on a ticket. */
  name: string;
  /** pi's startup thinking level for runs under this profile. */
  thinking: ThinkingLevel;
  /** Whether the profile writes to the repo and shares the writer cap. */
  touchesRepo: boolean;
}

const DEVELOPER: AgentProfile = { name: "developer", thinking: "low", touchesRepo: true };

export const PROFILES = {
  developer: DEVELOPER,
  reviewer: { name: "reviewer", thinking: "high", touchesRepo: false },
  tester: { name: "tester", thinking: "low", touchesRepo: true },
  assistant: { name: "assistant", thinking: "low", touchesRepo: false },
} satisfies Record<string, AgentProfile>;

export function profileFor(name: string | null | undefined): AgentProfile {
  if (name && Object.hasOwn(PROFILES, name)) return PROFILES[name as keyof typeof PROFILES];
  return DEVELOPER;
}
