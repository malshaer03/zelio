/**
 * The kind of change a ticket is, and the branch prefix that says so.
 *
 * The type is a per-card choice: the planner picks the one that fits the goal,
 * and the person can correct it in the card editor before confirming. A ticket
 * that never had one recorded still gets a branch, so the default is a real
 * member of the list rather than an empty prefix: `feat/` is what an unlabelled
 * card is assumed to be.
 *
 * The type is used in exactly one place — the branch name. It is not a commit
 * prefix and not a pull-request title, because those are written by the run.
 */
export const CHANGE_TYPES = ["feat", "fix", "chore", "docs", "refactor", "test", "perf"] as const;

export type ChangeType = (typeof CHANGE_TYPES)[number];

/** What an unlabelled card is assumed to be. */
export const DEFAULT_CHANGE_TYPE: ChangeType = "feat";

export function parseChangeType(value: unknown): ChangeType | null {
  if (typeof value !== "string") return null;
  const normalised = value.trim().toLowerCase();
  return CHANGE_TYPES.includes(normalised as ChangeType) ? (normalised as ChangeType) : null;
}

/** The type to build a branch from: the recorded one, or the default. */
export function changeTypeOf(value: unknown): ChangeType {
  return parseChangeType(value) ?? DEFAULT_CHANGE_TYPE;
}

/**
 * A title as a ref fragment: "Add the ticket search palette!" becomes
 * "add-the-ticket-search-palette". Anything that is not a letter or a digit is
 * a separator, so a title in another script still contributes what it can and
 * an empty result falls back to the caller's word for "a ticket".
 */
export function branchSlug(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
}

/**
 * The id as a ref fragment. It is the part that makes a branch unique: two
 * cards with the same title and the same type would otherwise be one branch,
 * and git would refuse the second worktree.
 */
export function branchSuffix(ticketId: string): string {
  const token = ticketId
    .toLowerCase()
    .replace(/^t-/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return token || "ticket";
}

/**
 * `feat/add-ticket-search-4f4f27ad`: the kind, what it does, and which ticket
 * it belongs to. A card with no type recorded still gets a prefix, because a
 * branch that starts with `/` is not a branch.
 *
 * Pure on purpose: the drawer shows the same name the worktree will use, and
 * the browser cannot import the module that touches git.
 */
export function ticketBranch(
  ticketId: string,
  options: { title?: string | null; type?: string | null } = {},
): string {
  const type = changeTypeOf(options.type);
  const slug = branchSlug(options.title ?? "") || "ticket";
  return `${type}/${slug}-${branchSuffix(ticketId)}`;
}
