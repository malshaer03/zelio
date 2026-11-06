import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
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
