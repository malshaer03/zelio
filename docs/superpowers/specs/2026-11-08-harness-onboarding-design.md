# Harness onboarding and Codex support

Date: 2026-11-08
Status: approved

## Intent

Zelio currently assumes pi: the planner, the ticket profiles and the model
discovery all speak pi's RPC and CLI by default. A person who runs
`npx zelio` for the first time should instead choose the harness once, on this
machine, and have that choice drive both the planner and the developer. The
first version offers two harnesses: pi and Codex. More harnesses are not part
of this change.

The first run must not leave a person with a board that looks ready and then
fails on their first New Task. Missing harnesses are installed during setup;
Codex is checked for an existing sign-in or API key before setup continues.
Zelio never runs `codex login` and never stores Codex credentials.

## The first run

1. The person runs `npx zelio` inside the repo they want to work on. Publishing
   the `zelio` package is a release prerequisite, not part of this code change.
2. Before Zelio's own login, the terminal runs a short setup wizard. It scans
   for pi and Codex, shows whether each is installed and its version, and asks
   which one to use.
3. If the chosen harness is missing, setup asks to install it. The install
   streams its output, then setup verifies the command and version.
4. For Codex only, setup checks `codex login status`. If it is not usable,
   setup stops and tells the person to run `codex login`, or to store an API
   key with `printenv OPENAI_API_KEY | codex login --with-api-key`, then waits
   for them to check again. `codex app-server` does not read `CODEX_API_KEY`
   or `OPENAI_API_KEY` from the environment; a stored Codex login is required.
   A successful check prints which method is stored: ChatGPT sign-in or API
   key. That is the same distinction `codex login status` already reports.
5. The existing Zelio browser login runs.
6. The board opens. An undismissable model dialog sits over it, listing the
   models the chosen harness reports. The person picks one model for the
   planner and the developer, or explicitly chooses the harness default.
7. New Task sends the description to the planner using that harness and model.
   The planner writes a ticket and the person confirms it as usual.
8. Later, the planner and developer may use different harnesses and models.
   That split UI is not part of this change; the data path must not make it
   impossible.

## Goals

- A fresh machine chooses pi or Codex once, before Zelio login.
- A missing harness can be installed in the same terminal flow.
- Codex is a first-class harness for both the planner and ticket runs.
- The first board open records one model for planning and development.
- Existing boards keep working without a mandatory new setup step.
- The same ticket, planner, trace and usage surfaces work for both harnesses.

## Non-goals

- Publishing the npm package.
- Running or managing `codex login` or any provider credential flow.
- Model choice in the terminal.
- A per-repo onboarding wizard.
- Harnesses other than pi and Codex.
- The ACP adapter itself; this change only defines the seam it will implement.
- The later planner/developer split UI.
- Windows support beyond whatever the existing app already does.

## Anti-goals

- A board that opens and only reveals a missing harness on the first New Task.
- Silently falling back to pi when Codex is missing or unauthenticated.
- Sending a pi model id to Codex, or a Codex model id to pi.
- Installing software from a browser request.
- Storing or logging a Codex API key.

## Decisions

**One setup per machine.** Harness and model are machine defaults, not repo
settings. They live in a `setup.json` beside the existing Zelio credentials.
A new repo picks up the same defaults without asking again.

**One harness drives both roles initially.** The chosen harness applies to the
planner and to every agent profile whose `harness` is empty. Per-profile
overrides already exist and keep winning. Later, planner and developer can
diverge without changing this onboarding choice.

**One model initially.** The dialog saves a single model. It applies to the
planner and to profiles whose `model` is empty, but only while the effective
harness is the setup harness. A profile that names a different harness uses its
own model or that harness's default.

**Codex uses `codex app-server`.** The app-server JSON-RPC surface provides
threads, turns, steering, interrupts, model discovery, token usage and
streamed item events. `codex exec --json` cannot steer a live turn, so it
cannot preserve the planner's budget behaviour.

**Every harness implements one adapter contract.** The current planner spawns
pi directly and sends pi RPC commands. Codex must not be bolted into that loop
with conditionals. One `HarnessSession` contract serves both ticket runs and
planner turns; pi and Codex are two implementations of it. A future harness is
another module plus capability flags, not another branch in the board or
planner.

**Existing boards skip the wizard.** If `.zelio/zelio.db` already exists when
Zelio starts, write a pi setup silently and keep the current behaviour. A
missing setup file is not a reason to interrupt an existing board.

**Setup is re-runnable.** Add `zelio setup`, which always runs the harness
wizard and overwrites the machine default. This is the path for an existing
board that wants Codex later, and the recovery path for a machine that was
configured with the wrong harness. A plain `zelio` keeps using the saved
setup.

**Codex auth is stored by Codex.** `codex app-server` only uses the login
stored by `codex login` or `codex login --with-api-key`; it ignores
`CODEX_API_KEY` and `OPENAI_API_KEY` in the environment. Zelio checks the
stored login, shows whether it is ChatGPT or an API key, and never captures the
key itself.

**The model dialog is undismissable.** It has no close control. It must offer
an explicit "Use harness default" action, so the person can still finish
without being trapped when model discovery fails or returns nothing.

## Architecture

### 1. Machine setup config

New file: `<Zelio config dir>/setup.json`, beside `credentials.json` and
`config.json`. The path uses the same platform and `ZELIO_CONFIG_DIR` rules as
credentials. It is a separate file so the existing `rememberApiUrl()` writer
cannot clobber it.

```json
{
  "version": 1,
  "harness": "codex",
  "model": "gpt-6-astra",
  "modelChosen": true,
  "completedAt": "2026-11-08T12:00:00.000Z"
}
```

- `harness`: `pi` or `codex`.
- `model`: empty means the harness default.
- `modelChosen`: false means the first-run model dialog still owes an answer.
- Writes are atomic and mode 0600. Malformed files fall back to defaults rather
  than crashing startup.

Precedence for the effective harness:

1. `--harness <command>`
2. `ZELIO_HARNESS`
3. `setup.json`
4. `pi`

The effective model is the profile's model when non-empty. Otherwise it is the
setup model only when the effective harness is the same harness the setup file
names. Otherwise it is empty, which means the harness default. This prevents a
model id from crossing harnesses when someone overrides `--harness` for one
process.

Profiles must keep their model and harness paired. Today an empty profile
harness means "the server default", so a profile can hold a pi model while the
machine default moves to Codex. Fix that as part of this change:

- migrate existing rows with a non-empty model and an empty harness to
  `harness = 'pi'`, which records what those models actually were;
- when the Agents page saves a model with an empty harness, fill in the
  effective harness in the same write;
- when the harness changes in the editor, clear the model field so a stale id
  cannot be submitted;
- make `/api/agent-models` default to the effective harness when the query
  omits one, instead of falling back straight to pi.

The profile's own harness and model remain the final override.

### 2. Harness registry

New code owns everything the rest of the app needs to know about a harness:

- stable id (`pi`, `codex`)
- display name
- default command and version arguments
- installed detection and version
- install command and a manual fallback
- optional auth check
- model listing
- ticket runtime factory
- planner factory

Detection resolves a command in this order: `PATH`, the npm global bin
(`npm prefix -g`), then `~/.local/bin`. This matters immediately after an npm
install: the current process may not have the new bin directory in `PATH` yet.
The resolved absolute command is used for version checks and subprocesses, but
the setup file stores the harness id, not a path that can rot after an update.

Known ids are selected by the resolved command's basename. A custom harness
command remains supported: an unrecognised command keeps the existing
pi-compatible runtime and `--list-models` discovery. This is the escape hatch
for people already using `ZELIO_HARNESS` with a pi-compatible wrapper.

#### The adapter contract

The registry returns a `HarnessAdapter`. The core never imports pi or Codex
modules directly.

```ts
interface HarnessAdapter {
  id: string;
  label: string;
  capabilities: {
    steer: boolean;
    interrupt: boolean;
    followUpPrompt: boolean;
    resume: boolean;
    sessionIdFromHarness: boolean;
    modelList: "native" | "flag" | "none";
    usage: boolean;
    images: boolean;
    readOnly: boolean;
    webSearch: boolean;
  };
  detect(): Promise<Detection>;
  auth(): Promise<AuthStatus>;
  install(): Promise<void>;
  models(command: string): Promise<ModelList>;
  start(request: HarnessRequest): HarnessSession;
}

interface HarnessRequest {
  mode: "plan" | "work";
  cwd: string;
  prompt: string;
  systemPrompt: string;
  model?: string;
  thinking?: ThinkingLevel;
  sessionId?: string;
  readOnly: boolean;
  images?: AttachmentImage[];
  env?: Record<string, string>;
  timeoutMs: number;
}

interface HarnessSession {
  events: AsyncIterable<AgentEvent>;
  steer(text: string): void;
  interrupt(): void;
  prompt(text: string): void;
  abort(): void;
  readonly aborted: boolean;
}
```

`mode` selects the role rules: `plan` is ephemeral and read-only, `work` is the
ticket run. A harness may implement `mode` with different flags internally, but
the core sees one contract. Methods that a harness cannot support are declared
false in `capabilities`; the core degrades rather than branching on a harness
id:

- no `steer`: the budget interrupts at the limit instead of asking first;
- no `interrupt`: the session is aborted at the process boundary;
- no `followUpPrompt`: the wrap-up is skipped and an honest capped result is
  recorded;
- no `resume`: a restart uses the existing cold-attempt path;
- no `modelList`: the model field stays free text;
- no `usage` or `images`: the face is simply absent, never zero or invented.

Adding a harness later means: implement `HarnessAdapter`, declare capabilities,
add its prompt fragment for tool differences, add a fixture, and register it.

ACP is the planned third adapter, and it is the reason the contract is worth
building now. The official ACP agent list currently includes Claude Agent (via
Zed's `claude-agent-acp` wrapper), OpenCode, Cursor, Gemini CLI, GitHub
Copilot, Goose, Qwen Code, Codex CLI (via `codex-acp`) and Pi (via `pi-acp`).
ACP v2 covers initialization and capability negotiation, session create and
resume, prompt lifecycle, streamed messages, tool calls, plans, usage, session
config options for models and thought level, cancellation, permissions and
elicitation. That is most of what Zelio needs.

ACP is not feature-identical across agents. Some agents speak it natively;
others need a wrapper package with its own install and auth. Mid-turn steering
is not a standard capability: ACP lets a client send a prompt during active
work, but whether the agent steers the current turn or queues the next one is
up to the agent. So the ACP adapter declares `steer: false` unless a future
capability says otherwise, and the planner budget falls back to interrupt at
the limit. It is one adapter for many agents, not a universal wire protocol
that makes per-harness metadata disappear.

Install commands, run without a shell and with inherited stdio:

- pi: `npm install -g --ignore-scripts @earendil-works/pi-coding-agent`
- Codex: `npm install -g @openai/codex`

If install fails or the command still cannot be found, setup prints the manual
command and the official docs URL. It does not fall back to another harness.

Codex compatibility is feature-based, with a tested floor. The current probe
ran Codex CLI 0.150.1. Setup treats a version older than 0.150.0 as needing an
upgrade and offers the same `npm install -g @openai/codex@latest` command. The
runtime also fails with a clear "Codex is too old" message if `app-server`
rejects `initialize`, `thread/start`, `turn/start`, `model/list` or
`thread/tokenUsage/updated`. The fake app-server fixture models the 0.150
protocol; a compatibility test asserts the floor message.

### 3. Terminal setup wizard

New module: `src/setup/onboarding.ts`. It runs in the CLI before the existing
Zelio login check. It uses `readline/promises`; no new terminal UI dependency.

The flow:

```text
Zelio setup

Which harness should run the planner and agents?

  1. pi     installed (1.4.0)
  2. codex  not installed

Choice [1]:
```

If the choice is missing, ask to install it, stream the install, then verify.
If Codex is installed but not authenticated, print the two ways to sign in and
wait for Enter before checking again. Ctrl+C exits without writing setup.

Setup writes `setup.json` after the harness is ready and before Zelio login.
The file's non-empty `harness` is the "harness setup is complete" marker. A
later Zelio login failure therefore skips the wizard next time and retries
login; the installed harness and its choice are not thrown away. The model
stays empty and `modelChosen` stays false until the board dialog saves it.

`zelio setup` is the explicit way to run the wizard again. It also resets
`modelChosen` to false, because a new harness makes the old model id suspect.

Special cases:

- `--demo` forces pi for the process and never prompts, so the UI verifier does
  not depend on the machine's saved harness.
- A non-TTY first run without an explicit harness prints the two flags and
  exits non-zero rather than hanging on a prompt.
- An explicit `--harness` or `ZELIO_HARNESS` skips the picker. If that command
  is missing, setup fails with the install instructions; it does not install
  implicitly.
- Existing boards skip the wizard as described above.

Pi does not get an auth gate in this version. Pi has its own provider login and
`pi auth check --model <model>`; Zelio prints one line saying that pi's provider
credentials are managed by pi. The first failed turn still reports pi's own
error on the card. Adding a pi readiness gate is a follow-up, not a silent
assumption.

### 4. Codex ticket runtime

New module: `src/run/codex-app-server.ts`, implementing `AgentRuntime`.

Each run starts one `codex app-server` process with JSONL over stdio. One
process per run mirrors the existing pi model and keeps failures isolated. The
client sends `initialize`, then `initialized`, then either `thread/start` or
`thread/resume`, then `turn/start`.

Ticket run configuration:

- `cwd`: the ticket worktree.
- Writable developer profiles use `sandbox: "danger-full-access"` at
  `thread/start` and `sandboxPolicy: { "type": "dangerFullAccess" }` at
  `turn/start`, with `approvalPolicy: "never"`. This is Codex's yolo mode and
  lets git update the shared worktree metadata as well as the ticket checkout.
- `readOnly: true` profiles use `sandbox: "read-only"` and
  `sandboxPolicy: { "type": "readOnly", "networkAccess": true }`.
- Network access stays available to both profiles because the planner and agent
  call the local Zelio board through the `zelio` shim.
- `model` and `effort`: from the profile and Zelio thinking level.
- `developerInstructions`: the existing `CODING_AGENT_PROMPT` and its per-run
  additions, followed by Codex-specific tool guidance. Leave `baseInstructions`
  unset so Codex can use its native model and tool instructions.
- Ticket runs keep project `AGENTS.md` loading on.

The thinking mapping is: `off`, `minimal` and `low` become `low`; the remaining
supported names pass through. A level the chosen model does not advertise is
clamped to the nearest lower advertised effort, then to the model default.

Event mapping:

| Codex event                              | Zelio event                         |
| ---------------------------------------- | ----------------------------------- |
| `item/started` with `commandExecution`   | `tool_start` with `bash`            |
| `item/started` with `fileChange`         | `tool_start` with `edit`            |
| `item/started` with `webSearch`          | `tool_start` with `web_search`      |
| `item/started` with `mcpToolCall`        | `tool_start` with the MCP tool name |
| `item/agentMessage/delta`                | `text`                              |
| `item/completed` with `commandExecution` | failed output, then `tool_end`      |
| `item/completed` with `fileChange`       | `tool_end`                          |
| `thread/tokenUsage/updated`              | `usage` using the `last` breakdown  |
| `turn/completed` status `completed`      | `settled`                           |
| `turn/completed` status `failed`         | `exit` with the turn error          |
| `error` with `willRetry: true`           | wait for Codex to retry             |
| other `error` notifications              | failed `exit` with the error        |
| process exit                             | `exit` with the stderr tail         |

`item/completed` carries the full turn items. The adapter consumes
notifications, not `turn.items`, to avoid replaying every item at the end.
`item/completed` text is used only when no delta arrived for that item.

Token usage comes from `thread/tokenUsage/updated`: input is `inputTokens` plus
`cachedInputTokens` plus `cacheWriteInputTokens`; output is `outputTokens`.
Codex does not report dollars, so cost is `null`, not zero.

Session handling:

- `thread/start` returns the Codex thread id. Add an `AgentEvent` variant
  `{ type: "session"; id }` and persist it on `agent_runs.session_id`.
- A fresh Codex run must not write `run.id` as its session id before the thread
  exists. Add a runtime capability (for example `sessionFromHarness: true`) so
  the manager leaves the column empty until the `session` event arrives.
- A resume passes the stored thread id to `thread/resume`. If the process dies
  before `thread/start` returned, the run is not resumable and the existing
  cold-attempt path takes over.
- `sessionDir` remains a pi-only option; Codex rollouts stay in the user's
  normal `CODEX_HOME`.

Abort sends `turn/interrupt`, waits briefly for `turn/completed`, then closes
stdin and escalates to SIGTERM/SIGKILL. The existing 30-minute timeout remains
the backstop.

Add `readOnly?: boolean` to `AgentSpawnOptions`; `RunManager` sets it from
`profile.touchesRepo === false`.

### 5. Planner sessions

The planner uses the same `HarnessSession` contract with `mode: "plan"`. The
existing budget loop in `runHarness` consumes only that contract, so its
steer/interrupt/wrap-up logic does not know which harness is underneath.

The pi implementation moves the current spawn, flag set, RPC parsing and
session commands out of `runHarness` without changing behaviour. The Codex
implementation starts an ephemeral app-server thread per planner turn:

- `sandboxPolicy`: `{ "type": "readOnly", "networkAccess": true }`.
- `approvalPolicy`: `never`.
- `config`: `web_search = "live"`, `project_doc_max_bytes = 0`.
- `baseInstructions`: the existing door-specific planner prompt.
- images: `localImage` inputs from the existing attachment paths.

Codex loads more user context than pi does. A probe showed that even with
`project_doc_max_bytes = 0`, app-server still loaded the global
`$CODEX_HOME/AGENTS.md`, and it also discovered the user's skills. There is no
documented per-thread switch that disables global AGENTS guidance. Do not
isolate `CODEX_HOME`: it holds the user's Codex auth, and copying `auth.json`
around is worse than the extra context. Instead:

- set `skills.include_instructions = false` and `skills.bundled.enabled = false`
  for planner threads;
- add one line to the planner prompt saying Zelio's role and read-only rules
  win over unrelated global guidance;
- keep the read-only sandbox as the enforcement, so a conflicting instruction
  cannot turn planning into implementation.

Ticket runs intentionally keep the user's global AGENTS, skills and Codex
configuration: they are doing the work and the person's existing habits apply.

Budget behaviour is unchanged: count tool starts, steer at the budget, interrupt
three calls past it, then send the no-tool wrap-up prompt if no plan block was
written. On Codex the wrap-up is a second `turn/start` on the same thread.

Tool parity is not exact. Codex has a native `web_search` but no `web_fetch` and
no `explore` extension. A small harness-capability paragraph is added to the
planner prompt for Codex: use `web_search` for discovery and a read-only shell
`curl` for a public page; there is no `explore` tool. The read-only sandbox is
the enforcement; it replaces pi's tool allowlist. The planner's returned JSON,
draft-card rules and `assumed` rules do not change.

Tool labels and actions are normalised before the budget loop sees them, so the
planner panel, the new-task wizard and ticket traces keep one vocabulary.

The retro pass is pi-only today: `reviewRunWithManager` spawns the harness with
pi's `--mode rpc` flags. For this version, skip retro when the effective
harness is not pi, and never pass pi flags to Codex. The main ticket and planner
loop must not depend on a supporting pass that has no Codex implementation.

### 6. Model discovery and the first-run dialog

`GET /api/agent-models?harness=<command>` dispatches through the registry:

- pi or an unknown pi-compatible command: existing `--list-models` behaviour.
- Codex: `model/list` over a short-lived app-server process.

The response keeps `models: string[]` for existing callers and adds optional
details (display name, default flag, supported efforts). A discovery failure
stays a non-fatal `error`, as it is today.

New endpoints:

- `GET /api/setup` returns the setup required by the board: harness, model,
  `modelChosen`.
- `PUT /api/setup` accepts one model and marks `modelChosen` true. It does not
  install anything and does not change the harness.

The board renders `FirstRunModelDialog` whenever `modelChosen` is false. It is
undismissable. It shows a loading state, then a model list with the harness
default selected, and a primary action. A "Use harness default" action always
works. If discovery fails, the dialog shows a free-text model field and the
error; the field stays free text because a custom provider may not be in
Codex's catalog. Saving writes `setup.json`, closes the dialog, and the next
planner turn uses the choice.

The dialog is a mount-path feature: its test renders `App` with stubbed `/api/*`
responses, not the dialog in isolation.

### 7. Board wiring

`createApp` receives a setup store that can read and write the machine config.
The planner's effective harness is the CLI/env override or the setup harness.
`RunManager` passes the same effective harness to profiles whose `harness` is
empty. Model resolution follows the rule in section 1.

The existing `--harness`, `ZELIO_HARNESS`, profile overrides, `--planner-thinking`
and `ZELIO_AGENT_THINKING` keep working. No new environment variable is needed
for the first version.

## Failure handling

| Moment                                 | Behaviour                                                                                           |
| -------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Harness not installed                  | Offer install; on failure show output and manual command.                                           |
| Install succeeds but command not found | Search npm global bin and `~/.local/bin`; otherwise fail with the manual command.                   |
| Codex not signed in                    | Stop setup, print `codex login` and `codex login --with-api-key`, wait for retry.                   |
| Codex auth expires later               | The first planner turn fails with Codex's error; the board reports it and does not fall back to pi. |
| Model discovery fails                  | Dialog still works with free text and harness default.                                              |
| Model list is empty                    | Harness default remains a valid choice.                                                             |
| Codex thread dies mid-turn             | Normal run failure path; resume if a thread id was persisted.                                       |
| Existing board after upgrade           | Silent pi setup; no wizard, no dialog.                                                              |

## Security

- Install commands are fixed strings per harness and run without a shell. No
  user-controlled text is interpolated into a command.
- Installation happens only in the terminal setup, before the HTTP server
  exists. The browser has no install endpoint.
- Codex auth is checked, never captured. `setup.json` contains no tokens.
- The model string is sent as JSON or argv data, never through a shell. Keep a
  reasonable length bound.
- The API key environment variable is never printed; only the remediation text
  mentions its name.

## Testing

Unit and integration tests, each run individually when touched:

- `test/harness-setup.test.ts`: detection, version parsing, install command
  selection, post-install path resolution, Codex auth gating, config write,
  `codex login status` parsing for ChatGPT and API-key sessions, existing-board
  skip, `zelio setup` rerun, demo skip, non-TTY failure.
- `test/codex-runtime.test.ts`: a fake `codex app-server` fixture speaking
  JSONL; thread start/resume, text deltas, command/file/web events, usage,
  session event, failed turn, abort, spawn error.
- `test/codex-planner.test.ts`: prompt assembly, read-only configuration,
  budget steer, interrupt overrun, wrap-up, plan extraction, stats.
- `test/harness-contract.test.ts`: a third fake adapter with `steer` and
  `modelList` disabled runs one ticket and one planner turn through the same
  core, proving the board and planner do not branch on pi or Codex ids.
- `test/agent-models.test.ts`: registry dispatch for pi, Codex, unknown command,
  failure fallback.
- `test/first-run-model.test.tsx`: render `App`; modal appears when setup says
  unchosen, model list loads, save hides it, default action works, discovery
  error leaves the free-text path usable.
- Existing planner, run-manager and settings tests are updated where the
  runtime contract changes. Add a profile migration test for a non-empty model
  with an empty harness becoming an explicit pi profile.

No `window.__zelio*` probes. The model dialog test reaches the dialog through
`App` and stubs the API.

## Rollout

- Implement the registry and setup config first, then the Codex ticket runtime,
  then the planner abstraction, then the model dialog. The order keeps a
  working pi board at every step.
- Do not remove pi or the custom-harness path.
- Update README's "one harness" claim and the install section before release.
- `pnpm check` plus each touched test file locally; CI runs the full suite.
- Publishing `zelio` to npm is required before `npx zelio` works for a new
  person, but is outside this change.

## Calls made

- Machine defaults live in a separate `setup.json`.
- The model dialog is undismissable but has an explicit harness-default action.
- npm global install is the first install path for both harnesses, with the
  official manual command as the fallback.
- Codex runs one app-server process per run rather than a shared daemon.
- Existing boards and demos skip onboarding.
- `zelio setup` is the explicit re-run and existing-board opt-in path.
- Codex auth means a stored Codex login; environment-only API keys are not
  accepted by app-server and setup says so.
- Profile models are paired with a harness, with a pi migration for old rows.
- Retro is skipped for non-pi harnesses in this version.
- Codex 0.150 is the tested protocol floor; older versions get an upgrade
  prompt, and runtime errors name the version problem.
- Future harnesses implement one `HarnessAdapter`/`HarnessSession` contract
  with capability flags; the core never branches on a harness id.
- The first version does not add the planner/developer split UI.
