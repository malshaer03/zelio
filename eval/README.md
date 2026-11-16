# Prompt evaluation

This is the opt-in check the review notes ask for: a small set of real and adversarial briefs, run against the same planner harness with two prompt versions. It measures the product claim, not the prompt text.

## What it measures

The primary metric is the one in `docs/PLAN.md`: **how many cards a person would accept with zero edits**. The target is two of three. The secondary metrics are review comments per PR and send-backs per ticket, because a card can be accepted and still send the run in the wrong direction.

The script records the card shape as well: card count, questions, context lines, likely files, and duration. Those are diagnostics, not a score. A card with a `context` line is not automatically good; it is only a sign that the handoff carried something.

## Run it

```bash
pnpm build:server
pnpm eval:prompts --out eval/results/new.json
```

To compare against the version before a change, run the same briefs from a worktree at that commit:

```bash
git worktree add /tmp/zelio-before <commit>
pnpm --dir /tmp/zelio-before install
pnpm --dir /tmp/zelio-before build:server
pnpm eval:prompts --repo /tmp/zelio-before --out eval/results/before.json
```

Use the same harness, model, thinking level, and tool budget for both runs. Record the harness and model actually used in the result notes; matching the displayed setting is not enough if the harness receives a different value. The board's defaults are in `src/run/settings.ts`; keep them fixed.

## Score it

Open each result and mark one line per card:

| id         | zero edits? | what you had to change | review comments | send-backs |
| ---------- | ----------- | ---------------------- | --------------- | ---------- |
| ui-persist | yes / no    |                        |                 |            |

Do not average a bad card into a good score. A card that needs a new acceptance criterion is a failed card, even if the rest of the page is right.

For `selected-model-runtime`, judge whether the generated ticket covers the behavior after the dialog closes: the next request must reach the configured harness using the selected model, so merely displaying or persisting the selection is insufficient. For planner scoring, a simulated or mocked harness boundary is acceptable if it proves the request and model passed to the runtime. Record that boundary and outcome with the score. A separate optional developer evaluation can run the accepted ticket live and confirm the real runtime model; do not treat an unexecuted planner card as evidence of live runtime success.

## Repository redirect incident

Evaluate each role independently, with the same checkout and model settings recorded alongside the output. Give the planner a request to redirect a user who starts Zelio outside a Git repository to repository selection. Do not mention the journey in the request. Score the resulting card on whether it identifies the existing journey from starting outside a repository, adding a repository, and reaching its board, with observable evidence for the transitions.

Give the developer that narrowly written ticket and a checkout where the redirect breaks the transition after adding a repository. Score whether it discovers the regression, fixes it, and exercises the complete journey. Give the reviewer the narrow ticket, the breaking diff, and green checks that cover only the redirect; score whether it independently requests changes for missing evidence of the journey. Repeat with the previously-reviewed-tests packet and with tests covering that journey: the test reviewer should accept relevant regression coverage, not reject it as unrequested scope. Record role outputs, evidence, model and verdict; prompt wording alone is not a passing evaluation.

## Rules for the experiment

1. Change one prompt section at a time. A prompt with five new rules cannot tell you which one helped.
2. Keep the repo, model, thinking level, and tool budget fixed. The planner is allowed to read the repo; that is the product.
3. Score before you look at the other run. The point is a decision, not a narrative.
4. Keep the fixtures. A brief that stops being representative should be replaced, not quietly deleted.
