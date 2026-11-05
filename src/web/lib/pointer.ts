/**
 * A phone is the same board reached by thumb, and its pointer is the reason
 * some behaviours have to differ. Focusing a field on a phone raises the
 * keyboard, which covers the screen the person just opened. Put the caret
 * somewhere because a mouse user would have clicked it themselves; a touch
 * user has not asked to type yet.
 *
 * Read at the moment of use rather than cached: the same tab can be a desktop
 * window and then a phone via devtools emulation, and the two answers differ.
 */
export function isCoarsePointer(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia?.("(pointer: coarse)")?.matches === true;
}
