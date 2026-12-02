import { join } from "node:path";

import { hasCommits, resolveBoardRoot, tildePath } from "../repo/locate.js";
import { pickRepo, type PickRepoOptions } from "./repo-picker.js";

export interface ChooseBoardRootOptions {
  cwd: string;
  isTTY: boolean;
  /** Tests drive the picker with a fake terminal; the CLI gets the real one. */
  pick?: (options: PickRepoOptions) => Promise<string | null>;
  warn?: (message: string) => void;
}

export type ChooseBoardRootResult = { root: string } | { error: string };

/**
 * The repository a plain `zelio` run opens, decided before setup and login.
 * Inside a repo it is that repo's root, with no question. Outside one, or in a
 * repo that holds other repos, the person picks in the terminal; without a
 * terminal there is no one to ask, so the run stops with what to do instead.
 */
export async function chooseBoardRoot(
  options: ChooseBoardRootOptions,
): Promise<ChooseBoardRootResult> {
  const pick = options.pick ?? pickRepo;
  const warn = options.warn ?? ((message: string) => console.error(message));
  const found = resolveBoardRoot(options.cwd);

  if (found.kind === "repo") return { root: found.root };

  if (found.kind === "none") {
    if (!options.isTTY) {
      return {
        error:
          `No git repository in ${tildePath(found.dir)}. ` +
          "Run zelio inside one, or pass --root <dir>.",
      };
    }
    const root = await pick({
      start: found.dir,
      notice: [`No git repository in ${tildePath(found.dir)}`, "Pick the repo this board is for:"],
    });
    return root ? { root } : { error: "No repo chosen." };
  }

  // A repo with other repos inside. Without a terminal, keep what a run did
  // before this check existed, and say why it may be the wrong folder.
  const count = found.nested.length;
  const others = `${count} other repo${count === 1 ? " is" : "s are"} inside it`;
  if (!options.isTTY) {
    warn(`\n  ${tildePath(found.root)} is a git repo, but ${others}. Opening it anyway.\n`);
    return { root: found.root };
  }
  const notice = [
    `${tildePath(found.root)} is a git repo, but ${others}.`,
    "Pick the one this board is for:",
  ];
  // Only a repo with no history is offered for removal: deleting a .git with
  // commits is the person's call, not a hint's.
  if (!hasCommits(found.root)) {
    notice.push(
      `If that .git was a mistake, delete it:  rm -rf ${tildePath(join(found.root, ".git"))}`,
    );
  }
  const root = await pick({ start: found.root, notice, initialEntries: found.nested });
  return root ? { root } : { error: "No repo chosen." };
}
