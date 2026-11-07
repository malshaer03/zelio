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
 * How many shells the docked terminal may keep alive at once. Each session is a
 * real process with its own scrollback, so the ceiling is about not turning the
 * board into a process supervisor. The panel's `+` and the route behind it read
 * the same number: a full panel refuses rather than killing a live shell.
 */
export const MAX_TERMINAL_SESSIONS = 6;
