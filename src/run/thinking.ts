/**
 * pi's thinking levels. The names are pi's, not the provider's: a model maps
 * them to whatever reasoning effort it actually supports, and pi clamps an
 * unsupported level upward. DeepSeek Flash, for example, has no `medium`, so
 * `medium` silently becomes `high` there.
 */
export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

export function parseThinkingLevel(value: string | null | undefined): ThinkingLevel | undefined {
  if (value === null || value === undefined) return undefined;
  const level = value.trim().toLowerCase();
  return (THINKING_LEVELS as readonly string[]).includes(level)
    ? (level as ThinkingLevel)
    : undefined;
}

/**
 * A configured level wins; a bad value is a startup error rather than a silent
 * fallback, because a typo would otherwise leave the agent at a level nobody
 * chose.
 */
export function resolveThinkingLevel(
  value: string | undefined,
  source: string,
  fallback: ThinkingLevel,
): ThinkingLevel {
  if (!value?.trim()) return fallback;
  const level = parseThinkingLevel(value);
  if (!level) {
    throw new Error(`${source} must be one of ${THINKING_LEVELS.join(", ")}; got "${value}"`);
  }
  return level;
}

/**
 * The lower of the two levels, by position in THINKING_LEVELS. A cap cannot
 * raise a level: a cap above the level returns the level unchanged.
 */
export function capThinking(level: ThinkingLevel, cap: ThinkingLevel): ThinkingLevel {
  return THINKING_LEVELS.indexOf(level) <= THINKING_LEVELS.indexOf(cap) ? level : cap;
}

/** The argv fragment that tells pi which level to run at. */
export function thinkingArgs(level: ThinkingLevel | undefined): string[] {
  return level ? ["--thinking", level] : [];
}
