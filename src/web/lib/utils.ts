import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * How long a run or a turn has been going: seconds alone while it is short,
 * then minutes, then hours. A long run reads as `1h 2m 5s` instead of one
 * growing seconds count, and no unit is zero-padded. A span that runs backwards
 * is clock skew rather than negative time, so it reads as `0s`.
 */
export function formatElapsed(ms: number): string {
  const total = Number.isFinite(ms) ? Math.max(0, Math.round(ms / 1000)) : 0;
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

/**
 * What a run or a ticket spent, in dollars. A missing price is said out loud
 * rather than printed as $0.00, because a harness that reports no cost is not
 * a free run. Sub-cent amounts keep two more decimals so they do not collapse
 * into the same `$0.00` as a genuinely unpriced run.
 */
export function formatRunCost(cost: number | null | undefined): string {
  if (typeof cost !== "number" || !Number.isFinite(cost) || cost < 0) return "Cost not reported";
  const cents = cost.toFixed(2);
  if (cost > 0 && cents === "0.00") return `$${cost.toFixed(4)}`;
  return `$${cents}`;
}

function formatTokenCount(count: number): string {
  if (count >= 1_000_000) return `${Number((count / 1_000_000).toFixed(1))}M`;
  if (count >= 1_000) return `${Number((count / 1_000).toFixed(1))}k`;
  return String(count);
}

/**
 * The input and output tokens a run reports, for a harness that prices nothing
 * (`1.2k in / 340 out tokens`). Null when there are no tokens to show, so the
 * caller can fall back to saying the cost was not reported.
 */
export function formatRunTokens(
  input: number | null | undefined,
  output: number | null | undefined,
): string | null {
  const inTokens = typeof input === "number" && Number.isFinite(input) ? Math.max(0, input) : 0;
  const outTokens = typeof output === "number" && Number.isFinite(output) ? Math.max(0, output) : 0;
  if (inTokens === 0 && outTokens === 0) return null;
  return `${formatTokenCount(inTokens)} in / ${formatTokenCount(outTokens)} out tokens`;
}

/**
 * What a run spent, or what it used when no price was reported: the dollar
 * amount when there is one, else its token counts, else the cost is said to be
 * not reported.
 */
export function formatRunSpend(
  cost: number | null | undefined,
  input: number | null | undefined,
  output: number | null | undefined,
): string {
  if (typeof cost === "number" && Number.isFinite(cost) && cost >= 0) return formatRunCost(cost);
  return formatRunTokens(input, output) ?? formatRunCost(null);
}
