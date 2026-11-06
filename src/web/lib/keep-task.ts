import type { DraftCard } from "../../orchestrator/types.js";

/**
 * What a closing wizard hands back. The cards are either already on screen or
 * still on their way in a turn that was started before the close; there is no
 * abort on the server, so the turn keeps running and its cards still arrive.
 */
export interface KeptTask {
  cards: DraftCard[] | Promise<DraftCard[]>;
  attachments: string[];
  /**
   * The new-task session these cards came from. A promise while the first turn
   * is still landing: the close wins the race, the session id arrives with the
   * turn, and the transcript still has to say what was kept.
   */
  session?: string | null | Promise<string | null>;
}

export type CreateTicket = (card: DraftCard, attachments: string[]) => Promise<unknown>;

/**
 * Tells the conversation what became of its plan: started, kept, or neither.
 * The server appends the line and clears the draft, which is why a keep must
 * call it too; otherwise the record keeps a plan for tickets that already exist.
 */
export type ConfirmKept = (
  outcome: { created: number; kept: number },
  session: string,
) => Promise<unknown>;

/**
 * Keeps what a closed wizard reached as draft tickets: one card per ticket,
 * unconfirmed, so nothing runs and no confirm request is sent.
 *
 * A turn that failed on its own wrote no card and is not an error to report.
 * A write that fails after the dialog is gone is: the answer is the server's
 * message, returned so the board's own error line can carry it. Whatever was
 * created before the failure stays, because a partial keep is still the
 * person's work and deleting it would be the opposite of keeping.
 *
 * The transcript line is best-effort: the tickets exist whether or not the
 * conversation row can be updated, and a failed line must not hide that.
 */
export async function keepTaskCards(
  keep: KeptTask | undefined,
  create: CreateTicket,
  confirm?: ConfirmKept,
): Promise<string | null> {
  if (!keep) return null;

  let cards: DraftCard[];
  try {
    cards = await keep.cards;
  } catch {
    return null;
  }

  let created = 0;
  let failure: string | null = null;
  for (const card of cards) {
    try {
      // Sequential on purpose: creation order is the order the cards appear,
      // and each keep is a separate write to the same database.
      // oxlint-disable-next-line no-await-in-loop
      await create(card, keep.attachments);
      created += 1;
    } catch (cause) {
      failure = cause instanceof Error ? cause.message : "could not keep those cards";
      break;
    }
  }

  if (created > 0) {
    let session: string | null = null;
    try {
      session = (await keep.session) ?? null;
    } catch {
      // The turn failed before it produced an id; the drafts still stand.
      session = null;
    }
    // `created: 0` is the whole point of a keep: no card started.
    if (session) await confirm?.({ created: 0, kept: created }, session).catch(() => undefined);
  }

  return failure;
}
