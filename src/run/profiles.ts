import type { ThinkingLevel } from "./thinking.js";

/**
 * A profile is the reusable description of an agent: which model and harness it
 * runs, at which thinking level, whether its work touches the repo, and any
 * extra instructions the person appended to the base prompt.
 *
 * The values here are the seed. They are written into the database on first
 * open and edited from the Agents page after that, so a running board reads the
 * stored row rather than this object.
 */
export interface AgentProfile {
  /** Stable id stored on a ticket. */
  name: string;
  /** Harness-specific model id. Empty means "the harness default". */
  model: string;
  /** Harness command. Empty means ZELIO_HARNESS, then `pi`. */
  harness: string;
  /** pi's startup thinking level for runs under this profile. */
  thinking: ThinkingLevel;
  /** Whether the profile writes to the repo and shares the writer cap. */
  touchesRepo: boolean;
  /** Appended after the base prompt. Empty leaves the base prompt untouched. */
  extraPrompt: string;
  /** Ids of skills whose text is appended after the extra prompt. */
  skills: string[];
}

const DEVELOPER: AgentProfile = {
  name: "developer",
  model: "",
  harness: "",
  thinking: "low",
  touchesRepo: true,
  extraPrompt: "",
  skills: [],
};

/** The four rows a fresh board starts with. */
export const PROFILES = {
  developer: DEVELOPER,
  reviewer: {
    name: "reviewer",
    model: "",
    harness: "",
    thinking: "high",
    touchesRepo: false,
    extraPrompt: "",
    skills: [],
  },
  tester: {
    name: "tester",
    model: "",
    harness: "",
    thinking: "low",
    touchesRepo: true,
    extraPrompt: "",
    skills: [],
  },
  assistant: {
    name: "assistant",
    model: "",
    harness: "",
    thinking: "low",
    touchesRepo: false,
    extraPrompt: "",
    skills: [],
  },
} satisfies Record<string, AgentProfile>;

export const PROFILE_NAMES = Object.keys(PROFILES);

/** The editable half of a profile. Permissions stay out of reach on purpose. */
export type ProfilePatch = Partial<
  Pick<AgentProfile, "model" | "harness" | "thinking" | "extraPrompt" | "skills">
>;

export function profileFor(name: string | null | undefined): AgentProfile {
  if (name && Object.hasOwn(PROFILES, name)) return PROFILES[name as keyof typeof PROFILES];
  return DEVELOPER;
}
