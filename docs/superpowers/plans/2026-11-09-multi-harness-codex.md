# Multi-Harness Onboarding and Codex Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a new machine choose pi or Codex once, install it if missing, run both the planner and ticket agents on that harness, and save one model for both through an undismissable first-run dialog.

**Architecture:** A machine setup file records the harness and model. A harness registry owns detection, install, auth, model discovery and adapter construction. Pi and Codex implement one normalized session contract for planner and ticket runs; the board and planner never branch on a harness id. Codex runs through `codex app-server` JSONL.

**Tech Stack:** Node 22, TypeScript, Hono, SQLite (`node:sqlite`), React 19, Vitest, `codex app-server` JSON-RPC/JSONL.

**Spec:** `docs/superpowers/specs/2026-11-08-harness-onboarding-design.md`

## Global Constraints

- Setup is once per machine, stored in `<config dir>/zelio/setup.json`; existing boards silently stay pi; `zelio setup` is the re-run path.
- One harness and one model drive the planner and every profile whose fields are empty; profile overrides win.
- Codex CLI floor is `0.150.0`; older versions get an upgrade prompt.
- Codex auth means stored `codex login` or `codex login --with-api-key`; `CODEX_API_KEY` and `OPENAI_API_KEY` env vars are not accepted by app-server.
- The first-run model dialog is undismissable but always offers "Use harness default".
- Install commands run without a shell: `npm install -g --ignore-scripts @earendil-works/pi-coding-agent` and `npm install -g @openai/codex`.
- No browser endpoint installs software. No silent pi fallback when Codex is missing, unauthenticated or too old.
- Retro is skipped for non-pi harnesses in this version.
- Never run the full suite locally. Run the touched test file, then `pnpm check`; CI runs the full suite.
- Conventional Commits, lowercase imperative subject, no tool footers. Show the staged preview and wait for confirmation before every commit, per `AGENTS.md`.

## Review Focus

- Codex missing, too old, or signed out at setup or first turn: the person sees the exact command, and nothing silently runs pi.
- Setup interrupted at any step: no half-written `setup.json`, no repeated install when the harness is already usable, no repeat of the wizard after a Zelio login failure.
- Harness/model mismatch through `--harness`, `ZELIO_HARNESS` or a profile: a pi model id never reaches Codex and a Codex model id never reaches pi.
- Codex thread lifecycle: a fresh run persists the returned thread id, a resume reopens it, an abort interrupts rather than duplicates work, and a missing thread id falls back to a cold attempt.
- Model discovery failure or an empty model list: the undismissable dialog still finishes through free text or the harness default.

---

### Task 1: Machine setup config and harness registry

**Files:**

- Create: `src/setup/config.ts`
- Create: `src/run/harnesses.ts`
- Create: `test/harness-setup.test.ts`

**Interfaces:**

- Consumes: `defaultSettingsPath()` from `src/cloud/credentials.ts` for the config directory.
- Produces:
  - `interface SetupConfig { version: 1; harness: string; model: string; modelChosen: boolean; completedAt: string | null }`
  - `defaultSetupPath(env?, platform?, home?): string`
  - `loadSetup(file?): SetupConfig`
  - `saveSetup(patch: Partial<SetupConfig>, file?): SetupConfig`
  - `interface SetupStore { read(): SetupConfig; save(patch: Partial<SetupConfig>): SetupConfig }`
  - `fileSetupStore(file?): SetupStore`
  - `interface HarnessDetection { id: string; label: string; command: string; installed: boolean; version: string | null }`
  - `detectHarnesses(deps?): Promise<HarnessDetection[]>`
  - `resolveHarnessCommand(id: string): Promise<string | null>`
  - `installHarness(id: string): Promise<void>`
  - `type HarnessAuth = { ok: true; method: "chatgpt" | "api-key" | "none" } | { ok: false; message: string }`
  - `checkHarnessAuth(id: string, deps?): Promise<HarnessAuth>`
  - `listHarnessModels(command: string, deps?): Promise<ModelList>`
  - `checkHarnessVersion(version: string | null): boolean`

- [ ] **Step 1: Write the failing config and registry tests**

Create `test/harness-setup.test.ts` with these cases:

```ts
it("round-trips setup and defaults a malformed file", () => {
  const file = join(tmpdir(), `zelio-setup-${randomUUID()}.json`);
  expect(loadSetup(file)).toEqual({
    version: 1,
    harness: "",
    model: "",
    modelChosen: false,
    completedAt: null,
  });
  saveSetup({ harness: "codex", modelChosen: false }, file);
  expect(loadSetup(file)).toMatchObject({ harness: "codex", modelChosen: false });
  writeFileSync(file, "not json");
  expect(loadSetup(file).harness).toBe("");
});

it("detects an installed harness, a missing harness and a version", async () => {
  const detected = await detectHarnesses({
    resolve: async (id) => (id === "pi" ? "/tmp/pi" : null),
    version: async () => "1.4.0",
  });
  expect(detected).toEqual([
    { id: "pi", label: "pi", command: "pi", installed: true, version: "1.4.0" },
    { id: "codex", label: "Codex", command: "codex", installed: false, version: null },
  ]);
});

it("parses both Codex login methods", async () => {
  await expect(
    checkHarnessAuth("codex", { loginStatus: async () => "Logged in using an API key" }),
  ).resolves.toEqual({ ok: true, method: "api-key" });
  await expect(
    checkHarnessAuth("codex", { loginStatus: async () => "Logged in using ChatGPT" }),
  ).resolves.toEqual({ ok: true, method: "chatgpt" });
  await expect(
    checkHarnessAuth("codex", { loginStatus: async () => "Not logged in" }),
  ).resolves.toMatchObject({ ok: false });
});

it("keeps pi model discovery on --list-models and Codex on model/list", async () => {
  const calls: string[] = [];
  await listHarnessModels("/tmp/pi", {
    listFlag: async () => {
      calls.push("flag");
      return { models: ["p1"], error: null };
    },
  });
  await listHarnessModels("/tmp/codex", {
    listCodex: async () => {
      calls.push("codex");
      return { models: ["c1"], error: null };
    },
  });
  expect(calls).toEqual(["flag", "codex"]);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm test test/harness-setup.test.ts`
Expected: FAIL, module `src/setup/config.ts` not found.

- [ ] **Step 3: Implement `src/setup/config.ts`**

Use `defaultSettingsPath()` to find the config directory, then `join(dirname(...), "setup.json")`. Read with `JSON.parse` and fall back field by field. Write with a temp file, `chmod 0o600`, rename, and `chmod 0o600` again. `saveSetup` merges with `loadSetup`; setting a non-empty `model` also sets `modelChosen: true`.

`loadSetup` returns `{ version: 1, harness: "", model: "", modelChosen: false, completedAt: null }` when the file is missing or malformed. Do not throw.

- [ ] **Step 4: Implement `src/run/harnesses.ts`**

The module owns:

```ts
export const HARNESSES = [
  {
    id: "pi",
    label: "pi",
    command: "pi",
    install: ["install", "-g", "--ignore-scripts", "@earendil-works/pi-coding-agent"],
  },
  { id: "codex", label: "Codex", command: "codex", install: ["install", "-g", "@openai/codex"] },
] as const;
```

`resolveHarnessCommand(id)` checks `PATH`, then `npm prefix -g` plus `/bin`, then `~/.local/bin`. Use `execFile` with no shell. Return the absolute path or null.

`detectHarnesses` runs `--version` and keeps the first line. Codex prints `codex-cli 0.150.1`; keep the full first line as `version` and add `checkHarnessVersion(version)` separately for the floor.

`checkHarnessVersion` extracts the first `x.y.z` from the string and returns true for `>= 0.150.0`; null or an unparseable version returns false.

`installHarness(id)` spawns `npm` with the args above, `stdio: "inherit"`, no shell, and rejects on non-zero exit.

`checkHarnessAuth("codex")` runs `codex login status`; exit 0 plus output containing `API key` is `api-key`, output containing `ChatGPT` is `chatgpt`. A non-zero exit or `Not logged in` is `{ ok: false, message: "Run codex login or printenv OPENAI_API_KEY | codex login --with-api-key" }`. `checkHarnessAuth("pi")` returns `{ ok: true, method: "none" }`.

`listHarnessModels(command, deps?)` uses the basename. Every non-Codex command calls `deps.listFlag` when supplied, otherwise `listAgentModels` from `src/run/models.ts`. Codex calls `deps.listCodex` when supplied; without that dependency it returns `{ models: [], error: "Codex model discovery is not wired yet" }`. Task 6/7 pass `listCodexModels` from Task 4. This keeps Task 1 compiling before the Codex client exists.

- [ ] **Step 5: Run the test to verify it passes**

Run: `pnpm test test/harness-setup.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/setup/config.ts src/run/harnesses.ts test/harness-setup.test.ts
# Show the staged preview and wait for confirmation before running:
git commit -m "feat: add harness setup config and registry"
```

---

### Task 2: Terminal onboarding and `zelio setup`

**Files:**

- Create: `src/setup/onboarding.ts`
- Modify: `src/cli.ts` (usage, command dispatch, startup before `new ZelioDb`)
- Create: `test/onboarding.test.ts`

**Interfaces:**

- Consumes: Task 1's `SetupConfig`, `loadSetup`, `saveSetup`, `detectHarnesses`, `installHarness`, `checkHarnessAuth`.
- Produces: `ensureSetup(options): Promise<SetupConfig>` with injected `ask`, `log`, `detect`, `install`, `auth`, `load`, `save`, `isTTY`, `existingBoard`, `demo`, `explicitHarness`, `force`.

- [ ] **Step 1: Write the failing onboarding tests**

Cover these in `test/onboarding.test.ts`:

```ts
it("asks for a harness, installs a missing choice, checks Codex auth and saves only after ready", async () => {
  const order: string[] = [];
  const result = await ensureSetup({
    isTTY: true,
    existingBoard: false,
    demo: false,
    load: () => emptySetup(),
    ask: async (question) => {
      order.push(question);
      return question.includes("install") ? "y" : "2";
    },
    detect: async () => [
      { id: "pi", label: "pi", command: "pi", installed: true, version: "1.4.0" },
      { id: "codex", label: "Codex", command: "codex", installed: false, version: null },
    ],
    install: async () => {
      order.push("install");
    },
    auth: async () => ({ ok: true, method: "api-key" }),
    save: (patch) => ({ ...emptySetup(), ...patch }),
    log: () => {},
  });
  expect(result.harness).toBe("codex");
  expect(result.modelChosen).toBe(false);
  expect(order.some((line) => line.includes("install"))).toBe(true);
});

it("blocks Codex when login status fails and retries until ready", async () => {
  let attempts = 0;
  const result = await ensureSetup({
    ...base(),
    ask: async () => "2",
    auth: async () =>
      ++attempts === 1
        ? { ok: false, message: "Run codex login" }
        : { ok: true, method: "chatgpt" },
  });
  expect(attempts).toBe(2);
  expect(result.harness).toBe("codex");
});

it("upgrades a Codex older than 0.150.0", async () => {
  const installed: string[] = [];
  let detections = 0;
  await ensureSetup({
    ...base(),
    ask: async (question) => (question.includes("Upgrade") ? "y" : "2"),
    detect: async () => {
      detections += 1;
      return [
        { id: "pi", label: "pi", command: "pi", installed: true, version: "1.4.0" },
        {
          id: "codex",
          label: "Codex",
          command: "codex",
          installed: true,
          version: detections === 1 ? "codex-cli 0.140.0" : "codex-cli 0.150.1",
        },
      ];
    },
    install: async () => {
      installed.push("codex");
    },
    auth: async () => ({ ok: true, method: "api-key" }),
  });
  expect(installed).toEqual(["codex"]);
});

it("skips the wizard for an existing board and writes pi", async () => {
  const saved: unknown[] = [];
  const result = await ensureSetup({
    ...base(),
    existingBoard: true,
    save: (patch) => {
      saved.push(patch);
      return { ...emptySetup(), ...patch };
    },
  });
  expect(result).toMatchObject({ harness: "pi", modelChosen: true });
  expect(saved).toHaveLength(1);
});

it("forces the picker on an existing board when zelio setup asks it to", async () => {
  const result = await ensureSetup({
    ...base(),
    existingBoard: true,
    force: true,
    ask: async () => "2",
    detect: async () => [
      { id: "pi", label: "pi", command: "pi", installed: true, version: "1.4.0" },
      {
        id: "codex",
        label: "Codex",
        command: "codex",
        installed: true,
        version: "codex-cli 0.150.1",
      },
    ],
    auth: async () => ({ ok: true, method: "chatgpt" }),
    save: (patch) => ({ ...emptySetup(), ...patch }),
  });
  expect(result.harness).toBe("codex");
});

it("refuses a non-TTY first run without an explicit harness", async () => {
  await expect(ensureSetup({ ...base(), isTTY: false })).rejects.toThrow(/--harness/);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm test test/onboarding.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `ensureSetup`**

Order:

1. `demo` returns `{ version: 1, harness: "pi", model: "", modelChosen: true, completedAt: null }` without saving.
2. `existingBoard` and an empty `harness` and `!force` saves `{ harness: "pi", modelChosen: true }` and returns.
3. `explicitHarness` detects it; if missing, throw with both install commands; if Codex, use the same auth retry loop, and in a non-TTY throw the auth message instead of waiting. Save `{ harness, modelChosen: true }` and return.
4. Existing non-empty `harness` returns it unless `force` is true.
5. Non-TTY throws `First run needs a terminal. Use --harness <pi|codex> or ZELIO_HARNESS.`
6. Print the numbered list, ask `Choice [1]:`, map `1`/`2`, ask `Install <label> now? [Y/n]`, install if missing, run auth for Codex in a retry loop, save `{ harness, modelChosen: false }`.
   Before saving Codex, parse the detected version. If it is below `0.150.0`, ask `Upgrade Codex now? [Y/n]`; on yes, log the upgrade, call `install("codex")`, re-detect and require a version at or above the floor. On no or a still-old version, throw `Codex 0.150.0 or newer is required. Run npm install -g @openai/codex@latest.`

Use `readline/promises` in `src/cli.ts` to build the `ask` function; keep `ensureSetup` free of readline so tests drive it directly.

- [ ] **Step 4: Wire the CLI**

In `src/cli.ts`:

- Add `zelio setup` to `usage()`.
- Add `if (argv[0] === "setup") { ... }` before `parseArgs`; build `zelioDir`, `existingBoard = existsSync(join(zelioDir, "zelio.db"))`, call `ensureSetup` with `explicitHarness: undefined, force: true`, print `Setup saved. Run zelio.` and exit 0.
- In the normal startup, compute `existingBoard` before `new ZelioDb`, build the readline `ask`, and call `ensureSetup` with `explicitHarness: options.harness ?? process.env.ZELIO_HARNESS`. Keep the returned config in a local; do not add the `setup` option to `createApp` until Task 6 creates `SetupStore`.
- If setup throws, print the message and exit 1. Do not continue to login or open the board.
- `--demo` passes `demo: true`.

- [ ] **Step 5: Run the onboarding test and the demo test**

Run: `pnpm test test/onboarding.test.ts`
Expected: PASS.

Run: `pnpm test test/demo.test.ts`
Expected: PASS; demo still boots without prompting.

- [ ] **Step 6: Commit**

```bash
git add src/setup/onboarding.ts src/cli.ts test/onboarding.test.ts
# Show the staged preview and wait for confirmation before running:
git commit -m "feat: add terminal harness onboarding"
```

---

### Task 3: Planner session contract and pi adapter

**Files:**

- Create: `src/orchestrator/session.ts`
- Create: `src/orchestrator/pi-session.ts`
- Modify: `src/orchestrator/runtime.ts` (replace the inline `runHarness` pi spawn/parse with the generic loop)
- Create: `test/planner-session.test.ts`

**Interfaces:**

- Consumes: `AgentEvent` from `src/run/types.ts`; existing pi RPC flags and `toolLabel` logic.
- Produces:
  - `interface PlannerRequest { cwd: string; systemPrompt: string; prompt: string; id: string; model?: string; thinking?: ThinkingLevel; images?: AttachmentImage[]; timeoutMs: number }`
  - `interface PlannerSession { events: AsyncIterable<AgentEvent>; steer(text: string): void; interrupt(): void; prompt(text: string): void; close(): void; abort(): void; readonly aborted: boolean }`
  - `type PlannerFactory = (request: PlannerRequest) => PlannerSession`
  - `runPlannerSession(session, options): Promise<string>` (the existing budget/status/stats loop)
  - `RunOptions.planner?: PlannerFactory`

- [ ] **Step 1: Write the failing session test**

Create `test/planner-session.test.ts` with a fake session that emits two tool starts and a plan block. Assert:

```ts
it("steers at the budget, then wraps up after an interrupt", async () => {
  const calls: string[] = [];
  const session = fakeSession({
    events: [toolStart("read"), toolStart("grep"), settled()],
    onSteer: (text) => calls.push(`steer:${text.slice(0, 12)}`),
    onInterrupt: () => calls.push("interrupt"),
    onPrompt: () => calls.push("prompt"),
  });
  await runPlannerSession(session, { budget: 2, timeoutMs: 5_000, id: "t1" });
  expect(calls[0]).toMatch(/^steer:/);
});
```

Also keep `test/planner-budget.test.ts` and `test/orchestrator.test.ts` as the acceptance for the pi adapter.

- [ ] **Step 2: Run the new test to verify it fails**

Run: `pnpm test test/planner-session.test.ts`
Expected: FAIL, `runPlannerSession` not found.

- [ ] **Step 3: Implement the generic loop**

Move the `runHarness` body after `spawn` into `runPlannerSession`. It owns:

- the first-event clock, tool counts, output chars and `TurnStats`;
- `report("Thinking", null)` and status publishing;
- `startAction`/`finishAction` updates;
- the budget steer at `toolCalls >= budget`, interrupt at `budget + 3`, and the wrap-up prompt when the turn ends without a plan block;
- the timeout and the `capped` value;
- `session.close()` once no further turn or wrap-up is needed.

The session owns process spawning, stdout JSONL parsing and the command methods. `runPlannerSession` never imports `node:child_process`.

- [ ] **Step 4: Implement `PiPlannerSession`**

Move the current `spawn(options.command, ["--mode", "rpc", ...])` block into `src/orchestrator/pi-session.ts`. It emits `AgentEvent`s with the same labels as today. Keep `--no-session`, the web extension, `TOOLS`, `--no-context-files`, the system prompt, thinking and images. `steer` writes `{ type: "steer" }`, `interrupt` writes `{ type: "abort" }`, `prompt` writes `{ type: "prompt" }`, `close` ends stdin, `abort` kills the child.

`runHarness` in `runtime.ts` becomes: choose `options.planner` or a default `PiPlannerSession`, construct `PlannerRequest`, and call `runPlannerSession`. Add the optional `planner` field to `RunOptions` and `SummaryOptions` in this task so the later Codex factory has a home.

- [ ] **Step 5: Run the session and existing planner tests**

Run: `pnpm test test/planner-session.test.ts`
Expected: PASS.

Run: `pnpm test test/planner-budget.test.ts`
Expected: PASS, including the hard-stop and wrap-up cases.

Run: `pnpm test test/orchestrator.test.ts`
Expected: PASS, including the fake-harness doctrine checks.

- [ ] **Step 6: Commit**

```bash
git add src/orchestrator/session.ts src/orchestrator/pi-session.ts src/orchestrator/runtime.ts test/planner-session.test.ts
# Show the staged preview and wait for confirmation before running:
git commit -m "refactor: split planner turns from pi rpc"
```

---

### Task 4: Codex JSONL client and ticket runtime

**Files:**

- Create: `src/run/codex-client.ts`
- Create: `src/run/codex-runtime.ts`
- Create: `test/fixtures/fake-codex-app-server.mjs`
- Create: `test/codex-runtime.test.ts`
- Modify: `src/run/types.ts` (`session` event, `readOnly` spawn option, `sessionIdFromHarness?`)

**Interfaces:**

- Consumes: `AgentRuntime`, `AgentEvent`, `AgentSpawnOptions`; Codex app-server v2 methods.
- Produces:
  - `class CodexClient { constructor(command: string, cwd: string, env?); request(method, params): Promise<any>; notify(method, params): void; events: AsyncIterable<unknown>; close(): void }`
  - `class CodexRuntime implements AgentRuntime { sessionIdFromHarness(): true; spawn(cwd, prompt, options): AgentRun }`
  - `listCodexModels(command: string): Promise<ModelList>`

- [ ] **Step 1: Extend the event and option types**

In `src/run/types.ts` add:

```ts
export type AgentEvent =
  | ...existing
  | { type: "session"; id: string };

export interface AgentSpawnOptions {
  ...existing
  readOnly?: boolean;
}

export interface AgentRuntime {
  sessionIdFromHarness?(command?: string): boolean;
  spawn(...): AgentRun;
}
```

- [ ] **Step 2: Write the failing runtime test and fixture**

The fixture reads JSONL requests. It answers `initialize`, `thread/start` with `{ thread: { id: "thr_test" } }`, `turn/start` with `{ turn: { id: "turn_test" } }`, then emits:

```json
{"method":"item/started","params":{"threadId":"thr_test","turnId":"turn_test","item":{"id":"i1","type":"commandExecution","command":"ls","status":"in_progress"}}}
{"method":"item/agentMessage/delta","params":{"threadId":"thr_test","turnId":"turn_test","itemId":"m1","delta":"working"}}
{"method":"item/completed","params":{"threadId":"thr_test","turnId":"turn_test","completedAtMs":1,"item":{"id":"i1","type":"commandExecution","command":"ls","status":"completed","exitCode":0,"aggregatedOutput":"README.md"}}}
{"method":"thread/tokenUsage/updated","params":{"threadId":"thr_test","turnId":"turn_test","tokenUsage":{"last":{"inputTokens":10,"cachedInputTokens":5,"cacheWriteInputTokens":2,"outputTokens":3,"reasoningOutputTokens":0,"totalTokens":20},"total":{"inputTokens":10,"cachedInputTokens":5,"cacheWriteInputTokens":2,"outputTokens":3,"reasoningOutputTokens":0,"totalTokens":20}}}}
{"method":"turn/completed","params":{"threadId":"thr_test","turn":{"id":"turn_test","items":[],"status":"completed"}}}
```

Test assertions:

```ts
expect(events).toContainEqual({ type: "session", id: "thr_test" });
expect(events).toContainEqual({ type: "text", text: "working" });
expect(events).toContainEqual({
  type: "tool_start",
  tool: "bash",
  args: { command: "ls" },
  label: "Running ls",
});
expect(events).toContainEqual({ type: "usage", input: 17, output: 3, cost: null });
expect(events.at(-1)).toMatchObject({ type: "exit", code: 0 });
```

Add cases for `thread/resume`, `turn/interrupt`, a failed `turn/completed`, and a spawn error.

- [ ] **Step 3: Run the test to verify it fails**

Run: `pnpm test test/codex-runtime.test.ts`
Expected: FAIL, `CodexRuntime` not found.

- [ ] **Step 4: Implement `CodexClient`**

Spawn `codex app-server` with stdio pipes and the run env. Split stdout on LF only. Keep a pending map by request id. Send `initialize` with `clientInfo: { name: "zelio", title: "Zelio", version: "0.1.0" }`, then `initialized`, then requests. Route notifications by `method`. Reject pending requests on process error/exit.

- [ ] **Step 5: Implement `CodexRuntime.spawn`**

Start or resume the thread with `cwd`, `baseInstructions: options.systemPrompt ?? CODING_AGENT_PROMPT`, `model`, `sandbox: options.readOnly ? "read-only" : "danger-full-access"`, and `approvalPolicy: "never"`. Start the turn with:

```ts
{
  threadId,
  input: [{ type: "text", text: prompt }],
  model,
  effort,
  sandboxPolicy: options.readOnly
    ? { type: "readOnly", networkAccess: true }
    : { type: "dangerFullAccess" },
}
```

Map events per the spec. Store the latest `thread/tokenUsage/updated` and emit one `usage` event at `turn/completed` using `tokenUsage.last`, so the manager's summing is correct. Emit `session` as soon as `thread/start` or `thread/resume` returns. After a completed or failed turn, close stdin and let the process exit produce the final `exit` event. Abort sends `turn/interrupt` with `{ threadId, turnId }`, waits two seconds, then closes stdin and escalates. `sessionIdFromHarness()` returns true.

`listCodexModels(command)` uses the same client, calls `model/list` with `{ limit: 100, includeHidden: false }`, and returns `{ models: data.map((m) => m.id), error: null }` or an error string.

- [ ] **Step 6: Run the tests to verify they pass**

Run: `pnpm test test/codex-runtime.test.ts`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/run/types.ts src/run/codex-client.ts src/run/codex-runtime.ts test/fixtures/fake-codex-app-server.mjs test/codex-runtime.test.ts
# Show the staged preview and wait for confirmation before running:
git commit -m "feat: add codex app-server runtime"
```

---

### Task 5: Codex planner session and prompt capability note

**Files:**

- Create: `src/orchestrator/codex-session.ts`
- Modify: `src/orchestrator/session.ts` (add `PlannerFactory`)
- Modify: `src/orchestrator/runtime.ts` (choose Codex session when the planner is Codex)
- Modify: `src/orchestrator/prompt.ts` and `src/orchestrator/new-task-prompt.ts` (one harness-capability paragraph for Codex)
- Create: `test/codex-planner.test.ts`

**Interfaces:**

- Consumes: `CodexClient`, `PlannerSession`, `PlannerRequest`.
- Produces:
  - `createCodexPlanner(command: string, model?: string): PlannerFactory`
  - `createPlanner(command: string, model?: string): PlannerFactory` — returns the Codex factory when the basename is `codex`, otherwise a pi factory using the existing command path.

- [ ] **Step 1: Write the failing planner test**

Use the fake app-server fixture. Assert:

- `thread/start` receives `ephemeral: true`, `cwd`, `baseInstructions` containing the new-task prompt, `sandbox: "read-only"`, `approvalPolicy: "never"`, and config with `web_search = "live"`, `project_doc_max_bytes = 0`, `skills.include_instructions = false`, `skills.bundled.enabled = false`.
- A tool start at the budget sends `turn/steer` with `expectedTurnId`.
- Three calls past the budget sends `turn/interrupt`.
- A turn without a plan block sends a second `turn/start` with `BUDGET_WRAPUP`.
- The returned text is parsed into cards by the existing plan parser.

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm test test/codex-planner.test.ts`
Expected: FAIL, `createCodexPlanner` not found.

- [ ] **Step 3: Implement `CodexPlannerSession`**

Implement `PlannerSession` over `CodexClient`. It starts an ephemeral thread, sends the prompt, parses item notifications into `AgentEvent`s, and exposes `steer`, `interrupt`, `prompt`, `close` and `abort`. `prompt` starts a new turn on the same thread; `close` closes app-server stdin. Do not persist planner threads.

`createCodexPlanner` returns a factory that builds a session for each `PlannerRequest`. The request supplies `systemPrompt`, `prompt`, `model`, `thinking`, `images`, `cwd` and `timeoutMs`.

`createPlanner(command, model)` returns `createCodexPlanner(command, model)` when the command basename is `codex`; otherwise it returns a factory that constructs `PiPlannerSession` with the command.

- [ ] **Step 4: Add the capability note**

In both planner prompts, when the effective harness is Codex, append one paragraph:

```text
On Codex you have a read-only shell and a native web_search. Use web_search for discovery and a read-only shell `curl` for a public page. There is no `explore` tool. Zelio's role and read-only rules win over unrelated global guidance.
```

`runOrchestrator` and `summarizeConversation` accept an optional `planner?: PlannerFactory`; when present, `runHarness` uses it. Keep the `command` fallback for tests and custom pi-compatible harnesses.

- [ ] **Step 5: Run the tests**

Run: `pnpm test test/codex-planner.test.ts`
Expected: PASS.

Run: `pnpm test test/planner-budget.test.ts`
Expected: PASS; pi budget unchanged.

- [ ] **Step 6: Commit**

```bash
git add src/orchestrator/codex-session.ts src/orchestrator/session.ts src/orchestrator/runtime.ts src/orchestrator/prompt.ts src/orchestrator/new-task-prompt.ts test/codex-planner.test.ts
# Show the staged preview and wait for confirmation before running:
git commit -m "feat: run the planner on codex"
```

---

### Task 6: Harness wiring, profile pairing and session persistence

**Files:**

- Create: `src/run/harness-runtime.ts`
- Modify: `src/run/manager.ts` (constructor defaults, `start`, `execute`, `reviewRun`)
- Modify: `src/db/db.ts` (profile migration, `setAgentRunSessionId`, `startAgentRun` seed flag)
- Modify: `src/server/app.ts` (`AppOptions.setup`, effective harness/model, runtime/planner selection, `/api/agent-models`)
- Modify: `src/run/retro.ts` (`RetroInput.harness`)
- Modify: `src/cli.ts` (retro callback uses the run's harness)
- Create: `test/harness-wiring.test.ts`
- Modify: `test/retro.test.ts` (add `harness: "pi"` to the fixture)

**Interfaces:**

- Consumes: Task 1 registry, Task 2 setup, Task 4 runtime, Task 5 planner.
- Produces:
  - `class HarnessRuntime implements AgentRuntime { constructor(options?: { timeoutMs?: number }); spawn(...) }`
  - `interface HarnessDefaults { harness: string; model: string }`
  - `RunManager` constructor gains `defaults: () => HarnessDefaults = () => ({ harness: "pi", model: "" })`.
  - `ZelioDb.setAgentRunSessionId(runId: string, sessionId: string): void`
  - `startAgentRun(..., session: { seedId?: boolean })`

- [ ] **Step 1: Write the failing wiring tests**

Cases:

```ts
it("uses the setup harness and model when the profile leaves them empty", () => {
  const manager = managerWith({ harness: "codex", model: "gpt-6-astra" });
  // Inspect the injected runtime's spawn options via a recording AgentRuntime.
  expect(seen.command).toBe("codex");
  expect(seen.model).toBe("gpt-6-astra");
  expect(seen.readOnly).toBe(false);
});

it("never sends the setup model to a different harness", () => {
  const manager = managerWith({ harness: "codex", model: "gpt-6-astra" }, { harness: "pi" });
  expect(seen.model).toBeUndefined();
});

it("persists the session id the harness reports", async () => {
  const runtime = recordingRuntime([
    { type: "session", id: "thr_1" },
    { type: "exit", code: 0, stderr: "", timedOut: false },
  ]);
  const manager = managerWithRuntime(runtime);
  // Start a ticket and wait for the run to end; expect db.latestAgentRun(...).session_id === "thr_1".
});

it("migrates a non-empty model on an empty harness to pi", () => {
  const file = join(tmpdir(), `zelio-profiles-${randomUUID()}.db`);
  const first = new ZelioDb(file);
  first.updateProfile("developer", { model: "claude-sonnet", harness: "" });
  first.close();
  const second = new ZelioDb(file);
  expect(second.getProfile("developer")).toMatchObject({
    model: "claude-sonnet",
    harness: "pi",
  });
  second.close();
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm test test/harness-wiring.test.ts`
Expected: FAIL on missing defaults or session persistence.

- [ ] **Step 3: Implement `HarnessRuntime` and `RunManager` defaults**

`HarnessRuntime.spawn` resolves `options.command` to a basename. `codex` delegates to `new CodexRuntime({ command, timeoutMs })`; every other command delegates to `new PiRpcRuntime({ command, timeoutMs })`. It forwards `sessionIdFromHarness(command)`. The manager computes:

```ts
const defaults = this.defaults();
const command = profile.harness.trim() || defaults.harness;
const model = profile.model.trim() || (command === defaults.harness ? defaults.model : "");
```

Pass `command`, `model: model || undefined`, `readOnly: !profile.touchesRepo`, and the session id rule. Store `command` on `ActiveRun` for retro.

- [ ] **Step 4: Persist the harness session id**

`startAgentRun` accepts `seedId?: boolean` (default true). When false and no session id is given, leave `session_id` null. The manager passes `seedId: !this.runtime.sessionIdFromHarness?.(command)` and sets `sessionId: record.session_id ?? (seedId ? record.id : undefined)`. On `{ type: "session" }`, call `db.setAgentRunSessionId(runId, event.id)`.

- [ ] **Step 5: Migrate profiles and skip non-pi retro**

In the `ZelioDb` constructor after `ensureColumn` calls, run:

```sql
UPDATE agent_profiles SET harness = 'pi' WHERE model <> '' AND (harness IS NULL OR harness = '')
```

In `src/cli.ts`, keep the existing `ZELIO_RETRO === "off"` gate; inside the callback, return null when `input.harness` is not a pi-compatible command, otherwise call `reviewRunWithManager(input, { command: input.harness })`. Add `harness` to `RetroInput` and set it from `ActiveRun.command` in `reviewRun`.

- [ ] **Step 6: Wire `createApp`**

Add `setup?: SetupStore` to `AppOptions`. Default to an in-memory pi setup with `modelChosen: true`. Compute:

```ts
const effectiveHarness = () =>
  harness?.trim() || process.env.ZELIO_HARNESS?.trim() || setupStore.read().harness || "pi";
const effectiveModel = () => {
  const saved = setupStore.read();
  return effectiveHarness() === saved.harness ? saved.model : "";
};
```

Pass `defaults: () => ({ harness: effectiveHarness(), model: effectiveModel() })` to `RunManager`. Pass `planner: createPlanner(effectiveHarness(), effectiveModel())` to `runOrchestrator` and `summarizeConversation`. Keep injected `runtime` and `plan` overrides winning for tests.

In `src/cli.ts`, pass `setup: fileSetupStore()` to `createApp` so the board sees the machine setup written in Task 2.

- [ ] **Step 7: Run the wiring and related tests**

Run: `pnpm test test/harness-wiring.test.ts`
Expected: PASS.

Run: `pnpm test test/agent-run.test.ts`
Expected: PASS.

Run: `pnpm test test/profiles.test.ts`
Expected: PASS.

Run: `pnpm test test/retro.test.ts`
Expected: PASS; the existing pi fixtures now carry `harness: "pi"`.

- [ ] **Step 8: Commit**

```bash
git add src/run/harness-runtime.ts src/run/manager.ts src/db/db.ts src/server/app.ts src/run/retro.ts src/cli.ts test/harness-wiring.test.ts
# Show the staged preview and wait for confirmation before running:
git commit -m "feat: wire harness defaults into agent runs"
```

---

### Task 7: Setup API, model discovery and first-run dialog

**Files:**

- Modify: `src/server/app.ts` (`GET /api/setup`, `PUT /api/setup`, `/api/agent-models`)
- Modify: `src/web/lib/api.ts` (setup types/methods)
- Create: `src/web/components/first-run-model.tsx`
- Modify: `src/web/App.tsx` (fetch setup, render dialog)
- Create: `test/first-run-model.test.ts`
- Create: `test/agent-models.test.ts`

**Interfaces:**

- Consumes: Task 2 setup store, Task 1 `listHarnessModels`.
- Produces:
  - `GET /api/setup -> { setup: SetupConfig }`
  - `PUT /api/setup { model: string } -> { setup: SetupConfig }`
  - `GET /api/agent-models?harness=<command> -> { harness, models, error }`
  - `FirstRunModelDialog({ api, harness, onSaved })`

- [ ] **Step 1: Write the failing API test**

`test/agent-models.test.ts`:

```ts
it("serves setup and saves the chosen model", async () => {
  const app = createApp({
    db,
    token,
    port: PORT,
    setup: memorySetup({ harness: "codex", modelChosen: false }),
  });
  const before = await get(app, "/api/setup");
  expect((await before.json()).setup).toMatchObject({
    harness: "codex",
    modelChosen: false,
  });
  const saved = await put(app, "/api/setup", { model: "gpt-6-astra" });
  expect((await saved.json()).setup).toMatchObject({
    model: "gpt-6-astra",
    modelChosen: true,
  });
});

it("dispatches Codex model discovery through the registry", async () => {
  const app = createApp({
    db,
    token,
    port: PORT,
    listModels: async (command) => ({ command, models: ["gpt-6-astra"], error: null }),
  });
  const response = await get(app, "/api/agent-models?harness=codex");
  expect((await response.json()).models).toEqual(["gpt-6-astra"]);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm test test/agent-models.test.ts`
Expected: FAIL, `/api/setup` returns 404.

- [ ] **Step 3: Implement the API**

`GET /api/setup` returns the setup store. `PUT /api/setup` accepts `{ model?: unknown }`, trims a string, rejects anything over 200 chars or non-string with 400, and calls `setupStore.save({ model, modelChosen: true })`. `GET /api/agent-models` uses `listHarnessModels(command)` with the effective harness when `harness` is empty.

Add `listModels?: (command: string) => Promise<ModelList>` to `AppOptions` for tests. The default is `(command) => listHarnessModels(command, { listCodex: listCodexModels })`, so the Codex branch is wired without making Task 1 import Task 4.

- [ ] **Step 4: Write the failing App mount test**

`test/first-run-model.test.ts` uses the happy-dom pattern from `test/ticket-card-app.test.ts`. Stub `/api/me`, `/api/snapshot`, `/api/profiles`, `/api/settings`, `/api/repo`, `/api/setup`, `/api/agent-models`, and `/api/version`. Return `modelChosen: false`, harness `codex`, models `["gpt-6-astra"]`.

Assert through `App`:

```ts
await vi.waitFor(() => expect(document.querySelector("[data-first-run-model]")).not.toBeNull());
expect(document.body.textContent).toContain("Choose a model");
expect(document.querySelector("[data-first-run-model] [aria-label='Close']")).toBeNull();
```

Select the model, click Continue, assert the PUT body has `{ model: "gpt-6-astra" }` and the dialog disappears. Add a second case where `/api/agent-models` returns `{ models: [], error: "not available" }`; assert the free-text input and "Use harness default" still finish.

- [ ] **Step 5: Run the test to verify it fails**

Run: `pnpm test test/first-run-model.test.ts`
Expected: FAIL, no `[data-first-run-model]`.

- [ ] **Step 6: Implement the dialog and wire `App`**

Create `FirstRunModelDialog` using the `pair-phone.tsx` overlay pattern: fixed inset, `role="dialog"`, `aria-modal="true"`, `data-first-run-model`, no close button, no backdrop click handler. It fetches models on mount, preselects the default (first model or the model marked default if details are present), shows a loading line, and offers a primary button plus "Use harness default". The primary button is disabled while saving. If discovery fails, show the error and a free-text input; both actions still work.

In `App.tsx`, add `setup` state and `api.setup()` in an effect beside the profiles fetch. Catch a failed setup read and leave the state null, so an older mock or a transient failure does not break the board. Render the dialog when `setup && !setup.modelChosen`, after the other dialogs. On save, set the local setup and close.

Add to `src/web/lib/api.ts`:

```ts
export interface SetupConfig {
  version: 1;
  harness: string;
  model: string;
  modelChosen: boolean;
  completedAt: string | null;
}
async setup(): Promise<SetupConfig>;
async saveSetup(model: string): Promise<SetupConfig>;
```

- [ ] **Step 7: Run the tests**

Run: `pnpm test test/agent-models.test.ts`
Expected: PASS.

Run: `pnpm test test/first-run-model.test.ts`
Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add src/server/app.ts src/web/lib/api.ts src/web/components/first-run-model.tsx src/web/App.tsx test/agent-models.test.ts test/first-run-model.test.ts
# Show the staged preview and wait for confirmation before running:
git commit -m "feat: add first-run model dialog"
```

---

### Task 8: Documentation and final verification

**Files:**

- Modify: `README.md` (harness support, first-run flow, Codex auth)
- Modify: `AGENTS.md` only if a command or invariant changed; otherwise leave it alone
- Modify: `docs/superpowers/specs/2026-11-08-harness-onboarding-design.md` status to `approved`

**Interfaces:**

- Consumes: every prior task.
- Produces: user-facing docs that match the shipped flow.

- [ ] **Step 1: Update README**

Replace the "one supported harness" claim with the two harnesses, the terminal first-run flow, `zelio setup`, the Codex stored-auth requirement, and the first-run model dialog. Keep the existing local-first wording. Do not claim ACP support; say the adapter seam is ready for it.

- [ ] **Step 2: Mark the spec approved**

Change `Status: proposal` to `Status: approved` in the spec.

- [ ] **Step 3: Run formatting, lint and types**

Run: `pnpm check`
Expected: PASS, no formatting, lint or type errors.

- [ ] **Step 4: Run the touched tests together**

Run:

```bash
pnpm test test/harness-setup.test.ts test/onboarding.test.ts test/planner-session.test.ts test/codex-runtime.test.ts test/codex-planner.test.ts test/harness-wiring.test.ts test/agent-models.test.ts test/first-run-model.test.ts test/planner-budget.test.ts test/orchestrator.test.ts test/agent-run.test.ts test/profiles.test.ts test/retro.test.ts test/demo.test.ts
```

Expected: PASS. Do not run the full suite; CI runs it.

- [ ] **Step 5: Build once**

Run: `pnpm build`
Expected: PASS; web and server bundles are emitted.

- [ ] **Step 6: Commit**

```bash
git add README.md docs/superpowers/specs/2026-11-08-harness-onboarding-design.md
# Show the staged preview and wait for confirmation before running:
git commit -m "docs: document multi-harness support"
```

---

## Self-Review

Spec coverage:

- Machine setup file, existing-board skip, `zelio setup`: Tasks 1-2.
- Terminal picker, install, Codex auth block: Task 2.
- Universal adapter seam, pi and Codex sessions: Tasks 3-5.
- Codex app-server, event mapping, usage, sessions, abort, resume: Task 4.
- Planner budget on Codex: Task 5.
- Effective harness/model precedence, profile pairing, migration, read-only runs, session persistence, retro skip: Task 6.
- Undismissable model dialog, model discovery, setup API: Task 7.
- Docs and release checks: Task 8.

Review Focus tests:

- Codex missing/old/signed out: Task 2 setup tests and Task 4 spawn-error test.
- Interrupted setup: Task 2 state-machine cases.
- Harness/model mismatch: Task 6 precedence tests.
- Codex thread lifecycle: Task 4 session/resume/abort tests.
- Model discovery failure: Task 7 free-text/default test.

The plan intentionally leaves the later planner/developer split UI and the ACP adapter out, as the spec does.
