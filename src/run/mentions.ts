import { PROFILES } from "./profiles.js";

/**
 * `@name` at a word boundary. Only known profiles count: `@user` is a person,
 * not an agent, and an unknown handle must stay a typo rather than start a run.
 */
const MENTION = /(^|[\s(])@([a-z0-9_-]+)/gi;

/**
 * A mention on its own is not a job. These are the things that read as a
 * reaction rather than an instruction; starting a run for them would move a
 * reviewed ticket just to be told "thanks".
 */
const REACTION =
  /^(thanks( you)?|ty|ok(ay)?|cool|nice|great|lgtm|done|perfect|yes|no|sure|looks good|looks great|all good)[.!]*$/i;

export function mentionedProfiles(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(MENTION)) {
    const name = match[2]?.toLowerCase();
    if (name && Object.hasOwn(PROFILES, name)) found.add(name);
  }
  return [...found];
}

/** The comment with the handles removed: the part that asks for something. */
export function mentionInstruction(text: string): string {
  return text.replace(MENTION, " ").replace(/\s+/g, " ").trim();
}

/**
 * A mention starts work only when something is left after the handle. This is
 * deliberately a floor, not a classifier: "why?" passes, "@developer thanks"
 * does not.
 */
export function hasMentionInstruction(text: string): boolean {
  const instruction = mentionInstruction(text);
  return instruction.length >= 3 && !REACTION.test(instruction);
}
