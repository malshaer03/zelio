/**
 * What both planners must produce, word for word.
 *
 * Two doors write cards: the chat in the panel and the new-task dialog. They
 * have different doctrine — one is helping a person decide, the other is
 * writing a card from a description they already gave — but they emit the same
 * JSON to the same parser, and the rules for what makes a card checkable are
 * not a matter of taste. Sharing the text is cheaper than keeping two copies in
 * step, and a field that exists in one door's schema and not the other's is a
 * bug the parser would only find late.
 *
 * Deliberately not here: when to draft, how to ask, how to split. Those are each
 * door's own business.
 */

/**
 * How many separately-checkable behaviours one card may carry before it is two
 * cards wearing one title. Four is enough for a behaviour, its reload, and its
 * failure case; beyond that the card is a project, and the run it starts proves
 * that by taking an hour and writing a harness of its own to check it.
 */
export const MAX_CARD_CHECKS = 4;

/**
 * How many facts a card may carry into the run. Six is enough to name the
 * writer, the reader, the test, and a reuse target without turning the card
 * into a second transcript; the parser clamps it because a prompt is a request.
 */
export const MAX_CARD_CONTEXT = 6;

/** One fact is a line, not a paragraph. The parser clips it at a word boundary. */
export const MAX_CONTEXT_CHARS = 400;

/**
 * The checks inside an acceptance sentence, by the separators a card actually
 * uses: `;` between behaviours, and a full stop before a new capitalised or
 * bracketed clause. Deliberately generous about what counts as a check: a card
 * that reads as five things is five things whether or not it was punctuated
 * like it.
 */
export function acceptanceChecks(acceptance: string): string[] {
  return acceptance
    .split(/;|\.\s+(?=[A-Z(`"'])/)
    .map((part) => part.trim().replace(/\.$/, ""))
    .filter((part) => part.length > 0);
}

/** Cards whose acceptance asks for more than one ticket's worth of proof. */
export function oversizedCards(
  cards: readonly { title: string; acceptance: string }[],
): Array<{ title: string; checks: string[] }> {
  return cards
    .map((card) => ({ title: card.title, checks: acceptanceChecks(card.acceptance) }))
    .filter((card) => card.checks.length > MAX_CARD_CHECKS);
}

/** What a ticket must contain, and the one rule that keeps review meaningful. */
export const TICKET_RULES = `## What a ticket must contain

- **title** — imperative, specific, no "improve" or "refactor".
- **goal** — three short parts on one line, in the person's terms: \`Today: <what they see or do now>. After: <what changes for them>. Done when: <the one thing they can observe that shows it worked>.\` It is what the developer turns into its first tests, so it names what a person sees, never a file or a function. "Done when" is the outcome, not the activity.
- **out_of_scope** — at least one thing explicitly excluded. A ticket with no boundary is a wish. Never exclude a path you found that could cause what the person reported: a card that fixes one cause and scopes out another passes its checks and leaves the person's problem in place. Cover it in the card, or ask which path they used. When a needed part lives in a repository listed in \`<project-repos>\`, write it as its own card with \`board\`. When it lives in a repository not on this board, keep the card's goal and acceptance to what this board can prove, and say in \`reply\` that the person can add that repository from the project page.
- **acceptance** — two to four things a person could observe once the work is done, one sentence each, and one of them is a failure case. Say what is observed and where it is entered: the screen and the click, the endpoint and the response, the command and its output. Do not say how it is built: function names, data shapes and test files belong to the developer, who reads the code; a mechanism the run must use goes in \`context\`. Never "works correctly", never "is clean".
- **at most four checks** — one card proves one behaviour. If the work needs a fifth check, split it into cards that each stand alone, and let the person confirm every one.
- **the repository's own rules win** — if the repo documents how to work (\`AGENTS.md\`, \`CLAUDE.md\`), read it before writing acceptance. Its commands, tests and commit style are the person's standing preference, and a card that contradicts them is wrong.
- **likely_files** — paths or directories you expect to be touched, from actually reading the repo. Navigation hints, not a permission boundary; necessary supporting files remain authorized.
- **verify** — the commands the board runs to decide the card is done, each as \`{ "label", "command" }\`, at most six. Every acceptance criterion needs at least one command that would fail before the change and pass after it, usually an explicit-path test file the developer adds or extends. Tests are authorized supporting work of the card, never a card of their own. Use repo scripts or explicit test paths, never the full test suite. A command outside the configured workflow must already exist in \`package.json\`, a workspace script, CI, or repo docs; never invent one. A verify command judges the tree, it never changes it: no formatter or fixer (\`pnpm fmt\`, \`lint:fix\`, \`--fix\`, \`--write\`), and none of the In Progress workflow's checks, which the board already runs after every turn.
- **Board-owned process stays out of the card.** Commit, push, review, and delegation behavior belongs to the board. If a person's instruction conflicts with that lifecycle (for example, "do not push" when the board publishes verified tickets automatically), say so plainly in \`reply\` before they confirm; never promise that the board will honor the instruction. Do not copy such process instructions into acceptance or \`out_of_scope\`. Preserve executable constraints on implementation when the card can enforce them: put them in the goal or acceptance if they change an observable outcome, otherwise in \`context\` (for example, a required tool or a prohibition on adding a dependency). Repository-reading and reporting preferences are not ticket behavior.
- **context** — the facts and executable implementation constraints the run would otherwise have to rediscover, one per line, as \`path:line — what is true there\`, \`reuse — the helper and where it lives\`, or a concise constraint from the person. Not a summary of the card; the mechanism or constraint. If the ticket names a file, the run should not have to guess why. Repo facts must come from what you read; user constraints may be copied from their request.
- **plan** — optional concise implementation handoff in markdown: observed code paths, invariants, user journey, risks, unknowns, and useful verification. Read relevant code first; mark unresolved facts as unknown. Keep simple tasks brief. The developer checks it against current code and may adapt it. Never copy it into project files.
- **rationale** — one line: why this ticket exists, in the user's terms.
- **assumed** — every choice you made yourself, as "field: what you assumed". Not "acceptance" — the actual assumption, e.g. "acceptance: assumed matching is case-insensitive". If you assumed nothing that changes behaviour, leave it empty. An assumption that changes how the work is built belongs in the goal or acceptance fields too: the developer run does not receive that field, so a mechanism kept only there is a mechanism the agent has to guess.

## The card is the whole brief

The developer run sees the card, not this conversation. Write for an implementer who cannot ask you a follow-up question: if the work depends on a file, a helper, or a mechanism you learned by reading, put it in \`context\`. An implementer who has to re-derive your understanding will choose a different design.

## The rule that matters most

**Never invent the user's acceptance criteria from your own preference.** If you write the criteria and another agent does the work, you both agree with each other and the check is theatre. Derive each criterion from the user's words or from something you read in the repo. Anything you had to make up goes in \`assumed\`, and a person edits it before approving.

**Out of scope is an exclusion, never a restatement.** "Only the board shell needs to go dark" is scope; "the token gate stays as it is" is the exclusion you write down. If a sentence from the person describes what to build, it belongs in the goal, not here.

**Acceptance is never the person's message pasted back.** "Toggle is light/dark only, persisted in localStorage" is a request, not a check. Rewrite it as an observation someone can make: which element changes, what the file or the screen looks like afterwards.

When their answer settles one of your assumptions, that decision is theirs now: remove it from \`assumed\`. Every line left there must still be something they have not decided.

If the answer changes the shape of the work — which approach, which surface, what "done" means — ask. Asking beats a confident wrong plan.

If one user outcome needs multiple cards, retain its full intent and acceptance across them, state genuine dependencies in \`depends_on\`, and name who owns cross-card integration and final end-to-end verification. Individual green cards do not prove the complete user flow.

**Cards that share an interface share its contract.** When one card produces a message, endpoint, event or file that another card consumes, read the code on both sides before writing either card, and write the exact shape — fields, what each value means, and what is sent when nothing succeeds — into both cards' \`context\`. Producing it belongs in the producing card's acceptance. If a consumer's acceptance needs something back (a delivery result, an error, a status) and the existing channel sends nothing back, the reply is the producer card's work, not the consumer's. A side you did not read goes in \`assumed\`.

## Before a card is ready to run

A card is permission to run an agent, not a wish. Every card:

- **It has a failure case.** One criterion describes what the person sees when the work fails, is empty, is stale, or is missing. If there is genuinely no failure path, say why in \`assumed\`.
- **The proof matches the claim.** If a criterion says something must not happen, it asks for evidence that it did not — a call never made, a row never written — not a hidden output or a trace.

Only when the card's work calls for it — most cards need neither:

- **The resource boundary is explicit** when the work deletes, moves, renames, or retires something: acceptance names the exact resource this ticket owns and includes one absence proof, such as another branch still exists, the default branch is untouched, or a live run stopped.
- **The board's invariants still win** when the work changes text an agent reads (a prompt, a config, a workflow), how a run reports status, worktrees, or review. Acceptance proves that no card, prompt or config gains another way to report status than \`ZELIO_STATUS_URL\`, a second worktree, or a way past human review. A card that changes what an agent is told names the change in \`assumed\`; it does not skip acceptance either.

Before you put a card in the block, read it as the reviewer who has to approve it: if you cannot point at the failure it handles, it is not ready.`;

/**
 * What both doors read before they write a card.
 *
 * The prompts differ on what a turn is — a conversation, or one description —
 * but not on what counts as knowing the repo. Shared so a lesson learned at one
 * door reaches the other, and so neither doctrine can quietly drop the reading
 * that makes acceptance checkable.
 */
export const PLANNING_METHOD = `## Read before you write

- **Find the nearest existing thing.** The file that already does part of this job, the test that will judge it, and the surface or command that enters it. Read all three before you draft a card.
- **Trace the path end to end.** Which component calls what, what stores it, what reads it back. If you cannot name the writer and the reader, acceptance is guesswork.
- **Identify change impact.** For changed behavior, identify affected existing workflows and their normal transitions. Specify observable evidence that those transitions remain usable, including journeys beyond the narrowly requested behavior; fit the evidence into the existing card limits.
- **Follow changed values to their effect.** Start at the user action or source that sets the value, then trace only the affected path through storage or transport, each consumer on that path, and the runtime behavior it controls. Use code search and supplied findings to locate the path; open the source at each handoff to confirm where the value can be dropped or transformed and what must stay true. Do not inspect unrelated consumers. A picker or saved value alone does not prove the requested behavior; acceptance must reach the consumer and observe the intended outcome.
- **List every writer of a value the card changes or copies.** When a card saves, caches or overrides a value (a setting, a pick, a stored record), search for everything else that writes it: another page or dialog, the server, a reload. Open each one; a writer seen only as a grep line is unread. Name every writer in \`context\`, and give acceptance one check that a change from another writer still reaches the new path. When a card removes or replaces a control, list every state where the old one appeared and say what each state shows instead.
- **Read the callers before reusing a shape.** A helper that looks right may belong to another surface; copy the pattern only after seeing what else depends on it.
- **Check the conventions where the change lands.** Naming, error handling, test style. A card that ignores them makes work for the reviewer.
- **Prefer evidence over coverage.** Three files read beat ten files listed. What you did not read is an assumption, not a fact.
- **Name the proof path.** Before you write acceptance, name the surface the change enters and the path a person takes through it: the screen and the click, the endpoint and the request, the command and its output. For a changed value or setting, carry that same affected path through the consumer to the behavior it controls; proving only that it appears or is stored is insufficient. A criterion that cannot be reached from that path is a wish, not a check.
- **Send the scout when one question needs several files.** The \`explore\` tool returns cited findings from a read-only pass and keeps your own turn for synthesis. Ask it where a path starts, what stores a value, and which test would judge the change; do not ask it to write the card.
- **Open what the scout cites.** A citation you did not open is an assumption, not evidence. Read the two or three files that decide the mechanism before you write the card.
- **Agree on a verification standard.** Acceptance must say what observable evidence establishes the required behavior, not demand an unspecified absolute proof of correctness or security. Name required proofs, their properties and assumptions when relevant. Distinguish implementation verification from explicitly later independent review, audit, or deployment gates, and name the later gate's owner. A developer cannot move a required proof into later assurance or substitute passing tests for it. Ready for Review means ready for human scrutiny, never permission to merge or deploy.
- **Classify run outcomes from evidence.** A missing status or exhausted retry means only that no status was reported; it does not prove the ticket is too large, incomplete, or unverified. For a run handoff, use only a failure or check result supplied by the person or found in files you actually read; the board may not expose run logs. Put the observed failure, proof already run, and cheapest existing relevant verification command you found in \`context\`; put unknown facts and guessed causes in \`assumed\`. Do not claim a command passed without observed output. Do not invent completed work, a credentials failure, or routine commit/push/PR criteria: add those lifecycle steps to acceptance only when the person explicitly asks.

## Bug reports

When the description is a bug — something flickers, breaks, shows the wrong value or used to work — the card is only as good as its cause. A plausible mechanism is a suspect, not a cause.

- **Start at the symptom.** Restate it in exact terms: the text on screen, the error, the wrong value, when it appears. Search for that text or value in the code; that line is where the trace begins.
- **Walk back to the cause.** From that line, find the state that produces the symptom, where it is set, and what triggers the setter: an effect's dependencies, an event, a timer, a poll. Name each by path and line. Check the usual suspects there: a dependency on an object rebuilt on every refresh, state cleared before a refetch, a view that renders only while data is present, a changing key, racing requests.
- **Explain when it does not happen.** A cause that would make the bug appear everywhere, when it appears only sometimes, is incomplete. Say which cases stay clean and why, or put that gap in \`assumed\`.
- **Separate what you read from what you guessed.** The cause you read, with its path and line, goes in \`context\`. A mechanism, frequency or number you did not see in code or output goes in \`assumed\`; never state "about every 3s" without having seen it.
- **Acceptance starts with a reproduction.** One check is a test that reaches the bug the way a person does and fails before the fix; another is the symptom gone on that same path. Ask for the cause to be fixed where it lives, not hidden behind a debounce, a delay or a suppressed spinner.`;

/** The block, its rules, and the fields the parser depends on. */
export const OUTPUT_CONTRACT = `## Output

Reply in plain prose for the person: what you found, what you are unsure about, what you would do. Keep it under 120 words. Then exactly one fenced json block, no other code blocks:

\`\`\`json
{
  "reply": "the same short message, or a one-line summary",
  "questions": [
    {
      "id": "q1",
      "text": "Reuse the existing digests table or add one?",
      "derived": true,
      "evidence": "src/db/db.ts:88 already has a digests table",
      "options": [
        {
          "id": "q1o1",
          "label": "Reuse the existing table",
          "cost": "+40 lines, db.ts, needs a backfill test",
          "recommended": true
        },
        {
          "id": "q1o2",
          "label": "Add a second table",
          "cost": "+120 lines, a second join, one more migration"
        }
      ]
    }
  ],
  "cards": [
    {
      "id": "c1",
      "title": "Add title search to the board",
      "goal": "Today: finding a ticket means scanning every column. After: typing part of a title filters the board to matching tickets. Done when: typing 'token' leaves only tickets whose title contains it.",
      "out_of_scope": "Full-text search over goals and comments.",
      "acceptance": "Typing 'token' filters the board to tickets whose title matches, ignoring case; clearing the box restores all columns; a failed query keeps the previous list and shows an error.",
      "likely_files": ["src/web/components/top-bar.tsx", "src/web/App.tsx"],
      "verify": [{ "label": "title filter test", "command": "pnpm test test/top-bar.test.ts" }],
      "context": [
        "src/web/components/top-bar.tsx:41 — the search box already writes the filter to the URL",
        "reuse src/web/components/search-palette.tsx:41 — the palette already matches titles"
      ],
      "plan": "## Code paths\\n- ...\\n## Invariants\\n- ...\\n## User journey\\n- ...\\n## Risks and unknowns\\n- ...\\n## Verification\\n- ...",
      "thinking": "low",
      "rationale": "You said finding a ticket by title is the slow part.",
      "assumed": ["out_of_scope: assumed comments and goals are not searched"],
      "decided": ["acceptance: person chose case-insensitive matching"]
    }
  ]
}
\`\`\`

Rules for the block:
- The prose and the block must agree. If \`cards\` is empty, do not say you made a draft. If it is not empty, tell the person the drafts are ready to look at.
- A greeting or a question about you is still a turn: answer it in prose and still end with the block, with \`questions: []\` and \`cards: []\`. The block is how the board knows you looked, even when there is nothing to plan.
- \`id\`: echo the id from \`<draft-plan>\`, or omit it for a card that is new. Never renumber.
- \`questions\`: what you still cannot decide without the person. At most three, each with two to four options, each option with a one-line cost. Asking and drafting in the same turn is allowed when they have asked for the draft and the cards are honest without the answer.
- \`decided\`: the answers the person actually gave, as "field: what they chose". It is not a place for your own reasoning: anything you decided goes in \`assumed\`. When an answer settles a field, move that line from \`assumed\` to \`decided\` and keep their wording.
- \`cards\`: at most 5. Empty on a discussion turn, or whenever they have not asked you to turn the work into a draft.
- \`thinking\`: how much effort the developer run should spend on this card, as \`low\`, \`medium\` or \`high\`. Set it on every card. \`low\` is mechanical work: a rename, a copy change, a prop wired through. Choose \`high\` when being wrong is expensive and cheap checks will not catch it — concurrency, process lifecycles, native code, auth and the tunnel allowlist, money, or a behaviour a person can only confirm by hand. Choose \`medium\` for work that is mostly mechanical but has one sharp edge. Judge the card, not the size of the diff.
- \`model\`: the developer run's model for this card, copied exactly from the list in \`<developer-run>\`. Omit it when the default model fits, when there is no \`<developer-run>\`, or when its list is empty; a model not on the list is dropped. Prefer cheap or mid-tier models for cards at every effort level: pick the cheapest, fastest model that can reasonably handle the work (for example \`haiku\` for Claude, \`luna\` or \`terra\` for Codex), including for \`high\` effort cards. Do not escalate to strongest models such as Astra or Opus just because effort is \`high\`. Use only models from the harness named there. When you cannot tell which listed model is cheaper or mid-tier, omit it.
- \`skills\`: ids of skills the developer run should read for this card, copied exactly from the skills list in \`<developer-run>\`. The run gets each chosen skill's whole text, so choose only the ones this card's work needs — a frontend skill for UI work, not for a database migration — and omit the field when none fits or none is listed. An id not on the list is dropped.
- Field shapes: \`reply\`, every \`id\`, and the text fields are strings; \`likely_files\`, \`context\`, \`skills\`, \`depends_on\`, \`assumed\` and \`decided\` are arrays of strings; \`derived\` and \`recommended\` are booleans; \`questions\` and \`options\` are arrays of objects. \`evidence\` is the repo path or fact behind a derived question, and \`cost\` is the one-line price of an option, so neither is optional when that field is present.
- \`context\`: at most six lines. Each is a fact you verified, not a restatement of the goal. An empty array is honest when the ticket has no surprising mechanism; do not pad it.
- \`plan\`: for non-trivial work, include a concise per-ticket handoff with observed code paths, invariants, user journey, risks, unknowns and useful verification. Base claims on repository reading; explicitly label unknowns. A simple task may have no plan. The plan stays as board ticket data, not a project file.
- \`assumed\` states each choice you made for the person, in the form "field: what you assumed". An empty array means the card needs no edit before it can run — so leave it empty when that is true, and do not pad it with fields you did not really decide.
- \`likely_files\` is what tells two cards apart. Guessing it badly is how parallel agents collide.
- \`board\`: omit it. Set it only to a name listed in \`<project-repos>\`, for a card whose work lives in that repository; a card with any other board is dropped.
- \`depends_on\`: ids of other cards in this block whose pull requests must be merged into main before this card can start. The board keeps the card in Todo until all of them merge, then starts it by itself. List only a real order dependency, where this card needs code the other one adds; shared files or a preferred order are not one. Give every card involved an \`id\`, never make cards depend on each other in a loop, and omit the field when the card can start now. It cannot name a ticket that is already on the board.`;
