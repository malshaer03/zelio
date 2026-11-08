import { describe, expect, it } from "vitest";

import {
  bashGuardReason,
  registerBashGuard,
  SHELL_READERS,
  type BashGuardDecision,
  type BashGuardToolCall,
} from "../src/run/bash-guard.js";

type Handler = (event: BashGuardToolCall) => Promise<BashGuardDecision>;

/** The real extension entry point, with the Pi API reduced to one hook. */
function extension(): Handler {
  let handler: Handler | undefined;
  registerBashGuard({
    on(event, callback) {
      expect(event).toBe("tool_call");
      handler = callback;
    },
  });
  if (!handler) throw new Error("the guard did not register a tool_call handler");
  return handler;
}

describe("the bash guard", () => {
  it("blocks a shell read before execution and names the tools that do the job", async () => {
    const guard = extension();
    const [cdGrep, sedRead] = await Promise.all([
      guard({
        toolName: "bash",
        input: { command: "cd /repo/.zelio/worktrees/T-1 && grep -rn foo src" },
      }),
      guard({
        toolName: "bash",
        input: { command: "sed -n 1,40p file" },
      }),
    ]);

    for (const decision of [cdGrep, sedRead]) {
      expect(decision?.block).toBe(true);
      expect(decision?.reason).toContain("read");
      expect(decision?.reason).toContain("grep");
      expect(decision?.reason).toContain("find");
      expect(decision?.reason).toContain("ls");
    }
    expect(cdGrep?.reason).toContain("grep");
    expect(sedRead?.reason).toContain("sed");
  });

  it("blocks every shell reader and search tool in command position", async () => {
    const guard = extension();
    const decisions = await Promise.all(
      SHELL_READERS.map(async (reader) => ({
        reader,
        decision: await guard({ toolName: "bash", input: { command: `${reader} -x file` } }),
      })),
    );
    for (const { reader, decision } of decisions) {
      expect(decision?.block).toBe(true);
      expect(decision?.reason).toContain(reader);
    }
  });

  it("leaves non-bash tools and the commands a run needs alone", async () => {
    const guard = extension();
    const allowed = [
      "pnpm check",
      'git commit -m "grep fix"',
      "gh pr create --body-file /tmp/body.md",
      'zelio ticket comment "$ZELIO_TICKET_ID" --type done --text "read the diff"',
      'curl -fsS -X POST "$ZELIO_STATUS_URL" -H "content-type: application/json" -d \'{"to":"review"}\'',
      "cd /repo/.zelio/worktrees/T-1 && pnpm exec vitest related src/run/pi-rpc.ts --run",
    ];

    const decisions = await Promise.all(
      allowed.map(async (command) => await guard({ toolName: "bash", input: { command } })),
    );
    for (const decision of decisions) expect(decision).toBeUndefined();
    expect(await guard({ toolName: "read", input: { path: "src/run/pi-rpc.ts" } })).toBeUndefined();
  });

  it("keeps the classifier narrow: arguments and wrapped reads are text", () => {
    expect(bashGuardReason('git commit -m "sed the notes"')).toBeNull();
    expect(bashGuardReason("awk '{print}' file")).toBeNull();
    expect(bashGuardReason("xargs cat")).toBeNull();
    expect(bashGuardReason("git log --oneline -3 | grep guard")).toContain("grep");
  });
});
