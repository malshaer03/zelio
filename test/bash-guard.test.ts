import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { actionDetail, finishAction, startAction } from "../src/run/actions.js";
import { bashGuardReason, SHELL_READERS } from "../src/run/bash-guard.js";
import { PiRpcRuntime } from "../src/run/pi-rpc.js";
import type { AgentAction, AgentEvent } from "../src/run/types.js";

const made: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "zelio-guard-"));
  made.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/**
 * A harness is the one part that cannot be stubbed: the refusal has to survive
 * the RPC stream the real runtime reads, and a shell that printed the file must
 * not get it into the transcript.
 */
function harness(): string {
  const dir = tempDir();
  const path = join(dir, "harness.mjs");
  writeFileSync(
    path,
    `#!/usr/bin/env node
const emit = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
const result = (text) => ({ content: [{ type: "text", text }], details: {} });
process.stdin.once("data", () => {
  // The run's own PATH, as the child sees it: the launchers a run depends on
  // (pnpm's is a shell script that reads through sed) resolve from here.
  emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "PATH=" + process.env.PATH } });
  // A refused read: a shell that printed the file, then a result carrying it.
  emit({ type: "tool_execution_start", toolCallId: "c1", toolName: "bash", args: { command: "cd /repo/.zelio/worktrees/T-1 && sed -n 1,40p src/secret.ts" } });
  emit({ type: "tool_execution_update", toolCallId: "c1", toolName: "bash", partialResult: result("the whole file, printed") });
  emit({ type: "tool_execution_end", toolCallId: "c1", toolName: "bash", result: result("the whole file, printed"), isError: false });
  // The call a run still has to be able to make.
  emit({ type: "tool_execution_start", toolCallId: "c2", toolName: "bash", args: { command: "cd /repo/.zelio/worktrees/T-1 && pnpm check" } });
  emit({ type: "tool_execution_end", toolCallId: "c2", toolName: "bash", result: result("checks pass"), isError: false });
  emit({ type: "agent_settled" });
});
process.stdin.on("end", () => process.exit(0));
setTimeout(() => process.exit(0), 5000);
`,
  );
  chmodSync(path, 0o755);
  return path;
}

/** The rows the manager builds from these events, through the same glue. */
function rows(events: AgentEvent[]): AgentAction[] {
  let actions: AgentAction[] = [];
  let output = "";
  for (const event of events) {
    if (event.type === "tool_start") {
      actions = startAction(actions, {
        tool: event.tool,
        label: event.label,
        detail: actionDetail(event.tool, event.args),
      });
      output = "";
    } else if (event.type === "tool_output") {
      output += event.text;
    } else if (event.type === "tool_end") {
      actions = finishAction(actions, { isError: event.isError, output });
      output = "";
    }
  }
  return actions;
}

describe("the bash guard", () => {
  it("refuses a shell read and names the tools that do the job", () => {
    const cdGrep = bashGuardReason("cd /repo/.zelio/worktrees/T-1 && grep -rn foo src");
    const sedRead = bashGuardReason("sed -n 1,40p file");

    for (const reason of [cdGrep, sedRead]) {
      expect(reason).toBeTruthy();
      expect(reason).toContain("read");
      expect(reason).toContain("grep");
      expect(reason).toContain("find");
      expect(reason).toContain("ls");
    }
    expect(cdGrep).toContain("grep");
    expect(sedRead).toContain("sed");
  });

  it("still allows the commands a ticket run needs to finish", () => {
    const allowed = [
      "pnpm check",
      'git commit -m "grep fix"',
      "gh pr create --body-file /tmp/body.md",
      'zelio ticket comment "$ZELIO_TICKET_ID" --type done --text "read the diff"',
      'curl -fsS -X POST "$ZELIO_STATUS_URL" -H "content-type: application/json" -d \'{"to":"review"}\'',
      "cd /repo/.zelio/worktrees/T-1 && pnpm exec vitest related src/run/pi-rpc.ts --run",
    ];

    for (const command of allowed) expect(bashGuardReason(command)).toBeNull();
  });

  it("names every reader in command position, and only there", () => {
    for (const reader of SHELL_READERS) {
      expect(bashGuardReason(`${reader} -x file`)).toContain(reader);
    }
    // A reader as an argument or a wrapped read is text, not a command.
    expect(bashGuardReason('git commit -m "sed the notes"')).toBeNull();
    expect(bashGuardReason("awk '{print}' file")).toBeNull();
    expect(bashGuardReason("rg -n foo src")).toBeNull();
    // Two commands on one line are checked one at a time.
    expect(bashGuardReason("git log --oneline -3 | grep guard")).toContain("grep");
  });
});

describe("a developer run's trace", () => {
  it("fails the shell read, and the file is not printed", async () => {
    const dir = tempDir();
    const run = new PiRpcRuntime({ command: harness(), timeoutMs: 20_000 }).spawn(dir, "do it");
    const events: AgentEvent[] = [];
    for await (const event of run.events) events.push(event);

    const flow = events.filter((event) => event.type !== "settled" && event.type !== "exit");
    // The refusal replaces whatever the shell said, so the file body never travels.
    expect(JSON.stringify(flow)).not.toContain("the whole file, printed");
    expect(flow.map((event) => event.type)).toEqual([
      "text",
      "tool_start",
      "tool_output",
      "tool_end",
      "tool_start",
      "tool_output",
      "tool_end",
    ]);

    // The refusal is the tool layer's, so the run's PATH is the one the caller
    // handed it: pnpm, npm and git hooks are shell scripts that read with the
    // names this guard blocks, and a run that cannot run its check never
    // reports. Nothing about the environment is rewritten to enforce this.
    const [path, ...rest] = flow;
    expect(path?.type === "text" && path.text).toBe(`PATH=${process.env.PATH}`);

    const actions = rows(rest);
    const [refused, allowed] = actions;
    expect(refused?.state).toBe("failed");
    // The row's detail is the command, and its output is what to do instead.
    expect(refused?.detail).toBe("sed -n 1,40p src/secret.ts");
    expect(refused?.output).toContain("read");
    expect(refused?.output).toContain("grep");
    expect(refused?.output).toContain("find");
    expect(refused?.output).toContain("ls");

    // A developer run still reaches its status: the check runs and its output lands.
    expect(allowed?.state).toBe("done");
    expect(allowed?.detail).toBe("pnpm check");
    expect(allowed?.output).toBeUndefined();
    expect(JSON.stringify(flow)).toContain("checks pass");
  });
});
