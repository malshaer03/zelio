import type { ZelioDb } from "../db/db.js";

/**
 * Sample board for `zelio --demo` and for eyeballing the UI without an
 * orchestrator. Deliberately covers every state the board renders, including a
 * `needs_human` blocker and an unconfirmed draft, so the layout can't be judged
 * on happy-path-only data.
 */
function spec(title: string, goal: string, acceptance: string, files: string[]) {
  return {
    title,
    goal,
    out_of_scope: "Anything this ticket doesn't name.",
    acceptance,
    likely_files: files,
  };
}

export function seedDemoBoard(db: ZelioDb): void {
  // Seeding on every launch appended a second board: 8 cards, restart, 16.
  // A demo board is a starting point, not a subscription.
  if (db.listTickets().length > 0) return;

  // Blocked, waiting on a human.
  const signIn = db.createTicket(
    spec(
      "Google sign-in for the dashboard",
      "Sign in with Google instead of a magic link",
      "Clicking Sign in with Google lands on the dashboard with a session cookie set",
      ["src/auth/google.ts", "src/routes/login.ts"],
    ),
  );
  db.confirmTicket(signIn.id);
  db.transition(signIn.id, "queued", { profile: "developer" });
  db.transition(signIn.id, "in_progress");
  db.transition(signIn.id, "blocked", {
    blocker_kind: "needs_human",
    blocker_reason: "The OAuth redirect has to be registered on your account",
    blocker_unblock:
      "1. Console → Credentials → OAuth client\n2. Add http://localhost:3000/auth/callback\n3. Put the value in .zelio/local.json\nThen hit Verify.",
  });

  // In progress, with a decision logged.
  const digest = db.createTicket(
    spec(
      "Daily email digests",
      "Send one digest per thread per day instead of one email per comment",
      "Posting 3 comments produces exactly 1 digest containing 3 rows",
      ["src/mailer.ts", "src/digest/"],
    ),
  );
  db.confirmTicket(digest.id);
  db.transition(digest.id, "queued", { profile: "developer" });
  db.transition(digest.id, "in_progress");
  db.addComment({
    ticket_id: digest.id,
    type: "decision",
    text: "Reusing the existing mailer queue instead of adding a second scheduler.",
  });

  // In review, diff ready.
  const webhooks = db.createTicket(
    spec(
      "Retry failed webhook deliveries",
      "A failed delivery retries with backoff instead of being dropped",
      "A 500 response retries 3 times, then lands in the dead-letter table",
      ["src/webhooks/deliver.ts"],
    ),
  );
  db.confirmTicket(webhooks.id);
  db.transition(webhooks.id, "queued", { profile: "developer" });
  db.transition(webhooks.id, "in_progress");
  db.transition(webhooks.id, "review");
  db.addComment({
    ticket_id: webhooks.id,
    type: "done",
    text: "Backoff and the dead-letter table are in. Tests cover the 500 path.",
  });
  pricedRun(db, webhooks.id, { tokens: 18_400, cost: 1.25 });

  // Done, merged.
  const readme = db.createTicket(
    spec(
      "Write the install section of the README",
      "A new user can install and run zelio from the README alone",
      "Following the README on a clean machine reaches a running board",
      ["README.md"],
    ),
  );
  db.confirmTicket(readme.id);
  db.transition(readme.id, "queued", { profile: "developer" });
  db.transition(readme.id, "in_progress");
  db.transition(readme.id, "review");
  db.transition(readme.id, "done");
  pricedRun(db, readme.id, { tokens: 9_200, cost: 0.48 });

  // Todo, confirmed and waiting for a slot.
  const shortcuts = db.createTicket(
    spec(
      "Keyboard shortcuts for review",
      "Approve and send back without touching the mouse",
      "Pressing a on a focused Review card approves it; r opens send-back",
      ["src/web/components/review.tsx"],
    ),
  );
  db.confirmTicket(shortcuts.id);
  pricedRun(db, shortcuts.id, { tokens: 7_800, cost: 0.21 });

  const columns = db.createTicket(
    spec(
      "Collapse empty board columns",
      "A column with no tickets takes less space instead of a full empty shell",
      "An empty column renders at a third of the width and shows its Add link on hover",
      ["src/web/components/column.tsx"],
    ),
  );
  db.confirmTicket(columns.id);
  // Two runs on one card, so the board's summed spend has something honest to
  // add up (0.30 + 0.12) without pretending a demo agent is still working.
  pricedRun(db, columns.id, { tokens: 12_400, cost: 0.3 });
  pricedRun(db, columns.id, { tokens: 5_600, cost: 0.12 });

  // Draft: spec incomplete, so the gate refuses it. Exactly what a half-written
  // `+ Add Task` card looks like.
  db.createTicket({
    title: "Publish the first npm release",
    goal: "npx zelio works from a clean machine",
  });

  db.createTicket({ title: "Add email digests" });
}

/**
 * A finished run with a price. Demo data is the only surface where a board can
 * be looked at with real numbers, so the spend tiles have a number to show.
 */
function pricedRun(db: ZelioDb, ticketId: string, usage: { tokens: number; cost: number }): void {
  const run = db.startAgentRun(ticketId);
  db.finishAgentRun(run.id, {
    state: "completed",
    exit_code: 0,
    git_status: "",
    git_diff: null,
    error: null,
    input_tokens: usage.tokens,
    output_tokens: 0,
    cost: usage.cost,
  });
}
