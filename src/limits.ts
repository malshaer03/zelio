/**
 * The caps the client and the server have to agree on.
 *
 * They live in one file because a box that accepts 4000 characters and a route
 * that refuses 4001 is a bug report, not a policy. A new task's description is
 * one message to the planner, so it carries one message's cap.
 */
export const MAX_MESSAGE_CHARS = 4000;
