import { execFile } from "node:child_process";

// Catch only the standard user-cancel error. Other failures must reach the UI.
export const REPO_PICKER_SCRIPT = `try
  return POSIX path of (choose folder with prompt "Choose a Git repository to add to Zelio")
on error number -128
  return ""
end try`;

export function pickRepoFolder(): Promise<string | null> {
  return new Promise((resolve, reject) => {
    execFile(
      "/usr/bin/osascript",
      ["-e", REPO_PICKER_SCRIPT],
      { encoding: "utf8" },
      (error, stdout) => {
        if (error) reject(new Error("Could not open the folder picker. Please try again."));
        else resolve(stdout.replace(/\r?\n$/, "") || null);
      },
    );
  });
}
