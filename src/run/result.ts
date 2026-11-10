/** A report declares evidence at the ticket's agreed standard, not universal correctness. */
export interface ResultEvidence {
  requirement: string;
  result: "met" | "failed" | "unverified";
  evidence: string;
  command?: string;
  limitations?: string;
}

export interface AssuranceHandoff {
  requirement: string;
  owner: string;
  next_step: string;
}

export interface RunResult {
  outcome: "ready_for_review" | "blocked";
  summary: string;
  required_evidence: ResultEvidence[];
  remaining_assurance: AssuranceHandoff[];
  reason?: string;
  unblock?: string;
}

export interface CommandEvidence {
  id: string;
  command: string;
  outcome: "passed" | "failed";
  revision: string | null;
}

export type ResultParse = { ok: true; report: RunResult } | { ok: false; error: string };

export function normaliseRunResult(value: unknown): ResultParse {
  const fail = (error: string): ResultParse => ({ ok: false, error });
  if (!value || typeof value !== "object" || Array.isArray(value))
    return fail("report must be an object");
  try {
    if (JSON.stringify(value).length > 32_000)
      return fail("report exceeds 32000 characters; keep evidence concise, not full transcripts");
  } catch {
    return fail("report must be JSON serializable");
  }
  const body = value as Record<string, unknown>;
  if (body.outcome !== "ready_for_review" && body.outcome !== "blocked") {
    return fail(
      "outcome must be ready_for_review or blocked; starting work already establishes In Progress, and Done belongs to human review",
    );
  }
  const text = (value: unknown, max = 2_000): string | undefined =>
    typeof value === "string" && value.trim() && value.trim().length <= max
      ? value.trim()
      : undefined;
  const summary = text(body.summary);
  if (!summary) return fail("summary must be nonempty and at most 2000 characters");
  const items = body.required_evidence ?? [];
  if (!Array.isArray(items) || items.length > 16)
    return fail("required_evidence must be an array of at most 16 requirements");
  const required_evidence: ResultEvidence[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object" || Array.isArray(item))
      return fail("each requirement needs a result and observed evidence");
    const row = item as Record<string, unknown>;
    const requirement = text(row.requirement, 1_000);
    const evidence = text(row.evidence);
    const command = row.command === undefined ? undefined : text(row.command, 3_000);
    const limitations = row.limitations === undefined ? undefined : text(row.limitations);
    if (
      !requirement ||
      !evidence ||
      !["met", "failed", "unverified"].includes(String(row.result)) ||
      (row.command !== undefined && !command) ||
      (row.limitations !== undefined && !limitations)
    ) {
      return fail(
        "each requirement needs bounded requirement/evidence text, result met/failed/unverified, and valid optional command/limitations",
      );
    }
    required_evidence.push({
      requirement,
      evidence,
      result: row.result as ResultEvidence["result"],
      ...(command ? { command } : {}),
      ...(limitations ? { limitations } : {}),
    });
  }
  const pending = body.remaining_assurance ?? [];
  if (!Array.isArray(pending) || pending.length > 8)
    return fail("remaining_assurance must contain at most 8 previously agreed later gates");
  const remaining_assurance: AssuranceHandoff[] = [];
  for (const item of pending) {
    if (!item || typeof item !== "object" || Array.isArray(item))
      return fail("each assurance handoff needs a requirement, owner, and next_step");
    const row = item as Record<string, unknown>;
    const requirement = text(row.requirement, 1_000);
    const owner = text(row.owner, 200);
    const next_step = text(row.next_step);
    if (!requirement || !owner || !next_step)
      return fail("each assurance handoff needs bounded requirement, owner, and next_step text");
    if (
      required_evidence.some(
        (entry) => entry.requirement.toLowerCase() === requirement.toLowerCase(),
      )
    ) {
      return fail("a required verification cannot also be deferred to remaining_assurance");
    }
    remaining_assurance.push({ requirement, owner, next_step });
  }
  const reason = text(body.reason);
  const unblock = text(body.unblock);
  if (body.outcome === "blocked" && (!reason || !unblock))
    return fail("Blocked requires a concrete reason and specific unblock condition");
  if (body.outcome === "ready_for_review") {
    if (!required_evidence.length)
      return fail("Review needs evidence for the ticket's required acceptance");
    if (required_evidence.some((entry) => entry.result !== "met"))
      return fail(
        "required evidence is failed or unverified; continue useful work rather than claiming Review",
      );
    if (!required_evidence.some((entry) => entry.command))
      return fail(
        "Review needs at least one observed passed verification command; evidence and limitations explain what it establishes",
      );
  }
  return {
    ok: true,
    report: {
      outcome: body.outcome,
      summary,
      required_evidence,
      remaining_assurance,
      ...(reason ? { reason } : {}),
      ...(unblock ? { unblock } : {}),
    },
  };
}

export function resultComment(report: RunResult): string {
  return [
    report.summary,
    ...report.required_evidence.map((entry) =>
      [
        `Requirement: ${entry.requirement} — ${entry.result}`,
        `Evidence: ${entry.evidence}`,
        ...(entry.command ? [`Verification: ${entry.command}`] : []),
        ...(entry.limitations ? [`Limitations: ${entry.limitations}`] : []),
      ].join("\n"),
    ),
    ...(report.remaining_assurance.length
      ? [
          "Remaining assurance (not completed):",
          ...report.remaining_assurance.map(
            (entry) => `${entry.requirement} — owner: ${entry.owner}; next: ${entry.next_step}`,
          ),
        ]
      : []),
    ...(report.outcome === "ready_for_review"
      ? [
          "Ready for human review, not a guarantee of correctness/security or authorization to deploy.",
        ]
      : [`Obstacle: ${report.reason}`, `Unblock: ${report.unblock}`]),
  ].join("\n\n");
}
