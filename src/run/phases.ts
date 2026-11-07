import type { DeveloperExecutionPhase } from "./types.js";

/** Best-effort trace phase; validation failures deliberately reopen implementation. */
export function phaseForTool(
  current: DeveloperExecutionPhase,
  tool: string,
  args: unknown,
  failed = false,
): DeveloperExecutionPhase {
  if (failed && current === "validate") return "implement";
  if (
    tool === "read" ||
    tool === "grep" ||
    tool === "find" ||
    tool === "ls" ||
    tool === "inspect"
  ) {
    return current === "inspect" ? "inspect" : current;
  }
  if (tool === "edit" || tool === "write") return "implement";
  if (tool !== "bash") return current;
  const command = String((args as { command?: unknown } | null)?.command ?? "");
  if (
    /\b(pnpm\s+(check|test|typecheck|lint|fmt:check)|npm\s+test|vitest|pytest|cargo\s+test)\b/.test(
      command,
    )
  )
    return "validate";
  if (
    /\b(git\s+(add|commit|push)|gh\s+pr\s+|zelio\s+ticket\s+comment|ZELIO_STATUS_URL)\b/.test(
      command,
    )
  )
    return "finish";
  return current;
}
