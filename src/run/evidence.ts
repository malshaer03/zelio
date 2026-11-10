import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { lstat, readlink } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

/** Content identity survives a commit; changed tracked/untracked inputs invalidate old checks. */
export async function evidenceRevision(worktree: string): Promise<string | null> {
  try {
    const { stdout } = await exec(
      "git",
      ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
      {
        cwd: worktree,
        encoding: "utf8",
        timeout: 2_000,
        maxBuffer: 4 * 1024 * 1024,
      },
    );
    const hash = createHash("sha256");
    for (const path of [...new Set(stdout.split("\0").filter(Boolean))].sort()) {
      hash.update(path).update("\0");
      const full = join(worktree, path);
      const stat = await lstat(full).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      if (!stat) {
        hash.update("deleted\0");
        continue;
      }
      hash.update(String(stat.mode)).update("\0");
      if (stat.isSymbolicLink()) hash.update(await readlink(full));
      else if (stat.isFile()) {
        for await (const chunk of createReadStream(full)) hash.update(chunk);
        const after = await lstat(full);
        if (stat.mtimeMs !== after.mtimeMs || stat.size !== after.size) return null;
      }
      hash.update("\0");
    }
    return hash.digest("hex");
  } catch {
    return null;
  }
}
