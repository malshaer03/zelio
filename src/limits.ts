/**
 * The caps the client and the server have to agree on.
 *
 * They live in one file because a box that accepts 4000 characters and a route
 * that refuses 4001 is a bug report, not a policy. A new task's description is
 * one message to the planner, so it carries one message's cap.
 */
export const MAX_MESSAGE_CHARS = 4000;

/**
 * A screenshot is a reference, not an album. Four is enough to show the screen,
 * the error and what it should look like instead; a fifth means the person is
 * describing a whole feature in pictures, which is a conversation.
 */
export const MAX_ATTACHMENTS = 4;

/**
 * The largest image the board will take in one request. Screenshots are well
 * under a megabyte; eight leaves room for a retina capture without letting a
 * raw camera photo become a turn's input. The client and the upload route read
 * the same number, so the picker refuses what the route would.
 */
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

/**
 * How long the board's own client (and the tunnel) wait on a planning request.
 * The server's deadline below has to land inside it: a client that gives up
 * first leaves the turn running with the lock held and nobody to hear the card.
 */
export const PLAN_TURN_CLIENT_WAIT_MS = 360_000;

/**
 * The whole planning request — index, intake, scouts and draft — ends here, ten
 * seconds before the client stops waiting. Each pass is handed what is left of
 * it, so the planner is told the real clock and the server, not the browser,
 * decides how a turn that ran long is reported.
 */
export const PLAN_TURN_DEADLINE_MS = PLAN_TURN_CLIENT_WAIT_MS - 10_000;
