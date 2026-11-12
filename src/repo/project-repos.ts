/**
 * Git repositories attached to a board besides its home repo.
 *
 * A board covers the folder `zelio-cli` ran in. The person can attach more local
 * repositories; each card then names the one it works in, and its worktree,
 * branch, AGENTS.md and merge watching happen there. This file decides which
 * folders may be attached. The refusals are about correctness: a folder that is
 * not a repository's top level, the home repo itself, a second board's repo, or
 * a name that would make two repos indistinguishable on the board.
 */
import { execFile } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { basename, isAbsolute, resolve } from "node:path";
import { promisify } from "node:util";

import type { ProjectRepo } from "../db/db.js";
import { defaultRegistryFile, processAlive, readRegistry } from "./linked-boards.js";

const execFileAsync = promisify(execFile);

/** A refusal the person can read. `status` is the HTTP status the route answers with. */
export class ProjectRepoError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 409,
  ) {
    super(message);
    this.name = "ProjectRepoError";
  }
}

function canonical(path: string): string {
  try {
    return realpathSync(resolve(path));
  } catch {
    return resolve(path);
  }
}

/**
 * Checks a folder the person typed and returns the name and canonical root it
 * would be attached under. Nothing is written: the caller stores the result.
 */
export async function validateRepoFolder(
  input: string,
  opts: { home: string; existing: ProjectRepo[]; registryFile?: string },
): Promise<{ name: string; root: string }> {
  const typed = typeof input === "string" ? input.trim() : "";
  if (!typed) throw new ProjectRepoError("Enter the folder of a git repository.", 400);
  if (!isAbsolute(typed)) throw new ProjectRepoError("Use the full path to the folder.", 400);
  if (!existsSync(typed)) throw new ProjectRepoError(`${typed} does not exist.`, 400);

  const root = canonical(typed);
  let topLevel: string;
  try {
    const { stdout } = await execFileAsync("git", ["-C", root, "rev-parse", "--show-toplevel"]);
    topLevel = canonical(stdout.trim());
  } catch {
    throw new ProjectRepoError(`${root} is not a git repository.`, 400);
  }
  if (topLevel !== root) {
    throw new ProjectRepoError(
      `${root} is inside a git repository, not at its top level. Add ${topLevel} instead.`,
      400,
    );
  }

  const home = canonical(opts.home);
  if (root === home) throw new ProjectRepoError("That is this board's own repository.", 409);
  if (opts.existing.some((repo) => canonical(repo.root) === root)) {
    throw new ProjectRepoError(`${root} is already attached to this board.`, 409);
  }

  const name = basename(root);
  if (name === basename(home)) {
    throw new ProjectRepoError(
      `A repository named ${name} is already this board's home. Rename the folder first.`,
      409,
    );
  }
  if (opts.existing.some((repo) => repo.name === name)) {
    throw new ProjectRepoError(`A repository named ${name} is already attached.`, 409);
  }

  const registry = readRegistry(opts.registryFile ?? defaultRegistryFile());
  const running = registry.find(
    (entry) => canonical(entry.root) === root && processAlive(entry.pid),
  );
  if (running) {
    throw new ProjectRepoError(
      `${root} has a Zelio board running right now. Stop that board before adding its repository here.`,
      409,
    );
  }

  return { name, root };
}
