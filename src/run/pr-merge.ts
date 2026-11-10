import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);

export type MergeMethod = "merge" | "squash" | "rebase";

export interface MergeOptions {
  methods: MergeMethod[];
  defaultMethod: MergeMethod | null;
}

export interface PullRequestSnapshot {
  state: "OPEN" | "CLOSED" | "MERGED";
  mergedAt: string | null;
  url: string;
  headRefOid: string;
  headRefName: string;
  baseRefName: string;
  mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  mergeStateStatus: string;
}

const PR_JSON = "state,mergedAt,url,headRefOid,headRefName,baseRefName,mergeable,mergeStateStatus";

function parsePullRequest(raw: string): PullRequestSnapshot {
  const body = JSON.parse(raw) as Record<string, unknown>;
  const state = typeof body.state === "string" ? body.state.toUpperCase() : "";
  const url = typeof body.url === "string" ? body.url : "";
  const headRefOid = typeof body.headRefOid === "string" ? body.headRefOid : "";
  const headRefName = typeof body.headRefName === "string" ? body.headRefName : "";
  const baseRefName = typeof body.baseRefName === "string" ? body.baseRefName : "";
  const mergeable = body.mergeable;
  const mergeStateStatus =
    typeof body.mergeStateStatus === "string" ? body.mergeStateStatus.toUpperCase() : "UNKNOWN";
  if (
    !["OPEN", "CLOSED", "MERGED"].includes(state) ||
    !url ||
    !headRefOid ||
    !headRefName ||
    !baseRefName ||
    !["MERGEABLE", "CONFLICTING", "UNKNOWN"].includes(String(mergeable))
  ) {
    throw new Error("GitHub did not return complete pull request details");
  }
  return {
    state: state as PullRequestSnapshot["state"],
    mergedAt: typeof body.mergedAt === "string" && body.mergedAt ? body.mergedAt : null,
    url,
    headRefOid,
    headRefName,
    baseRefName,
    mergeable: mergeable as PullRequestSnapshot["mergeable"],
    mergeStateStatus,
  };
}

function repositoryFromPullRequest(url: string): { owner: string; repo: string } {
  const match = url.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:\/|$)/i);
  if (!match) throw new Error("Only GitHub pull requests can be merged from the board");
  return { owner: match[1]!, repo: match[2]! };
}

export async function readPullRequestSnapshot(
  path: string,
  prUrl: string,
  ghCommand = "gh",
): Promise<PullRequestSnapshot> {
  const { stdout } = await exec(ghCommand, ["pr", "view", "--json", PR_JSON], {
    cwd: path,
    timeout: 15_000,
  });
  const pr = parsePullRequest(String(stdout));
  if (pr.url.replace(/\/$/, "") !== prUrl.replace(/\/$/, "")) {
    throw new Error("GitHub returned a different pull request");
  }
  return pr;
}

export async function readMergeOptions(
  path: string,
  prUrl: string,
  ghCommand = "gh",
): Promise<MergeOptions> {
  const { owner, repo } = repositoryFromPullRequest(prUrl);
  const { stdout } = await exec(ghCommand, ["api", `repos/${owner}/${repo}`], {
    cwd: path,
    timeout: 15_000,
  });
  const settings = JSON.parse(String(stdout)) as Record<string, unknown>;
  const methods: MergeMethod[] = [];
  if (settings.allow_merge_commit === true) methods.push("merge");
  if (settings.allow_squash_merge === true) methods.push("squash");
  if (settings.allow_rebase_merge === true) methods.push("rebase");
  const defaultMethod = methods.includes("squash")
    ? "squash"
    : methods.includes("merge")
      ? "merge"
      : (methods[0] ?? null);
  return { methods, defaultMethod };
}

export function mergeBlockReason(pr: PullRequestSnapshot): string | null {
  if (pr.state !== "OPEN") return `Pull request is ${pr.state.toLowerCase()}`;
  if (pr.mergeable === "CONFLICTING" || pr.mergeStateStatus === "DIRTY") {
    return "Resolve merge conflicts before merging";
  }
  if (pr.mergeable !== "MERGEABLE") return "GitHub is checking whether this pull request can merge";
  if (pr.mergeStateStatus !== "CLEAN") {
    const labels: Record<string, string> = {
      BLOCKED: "Required reviews or checks are still pending",
      BEHIND: "Update this branch before merging",
      UNSTABLE: "One or more required checks did not pass",
      DRAFT: "Mark this pull request ready for review before merging",
      UNKNOWN: "GitHub is checking merge requirements",
    };
    return labels[pr.mergeStateStatus] ?? "GitHub has not marked this pull request ready to merge";
  }
  return null;
}

export async function mergePullRequest(
  path: string,
  prUrl: string,
  method: MergeMethod,
  expectedHead: string,
  ghCommand = "gh",
  beforeMerge?: () => void,
): Promise<PullRequestSnapshot> {
  const before = await readPullRequestSnapshot(path, prUrl, ghCommand);
  if (before.headRefOid !== expectedHead) {
    throw new Error("The pull request changed since it was reviewed. Refresh and try again.");
  }
  const blocked = mergeBlockReason(before);
  if (blocked) throw new Error(blocked);
  const options = await readMergeOptions(path, prUrl, ghCommand);
  if (!options.methods.includes(method))
    throw new Error("That merge method is not allowed by this repository");

  const latest = await readPullRequestSnapshot(path, prUrl, ghCommand);
  if (latest.headRefOid !== expectedHead) {
    throw new Error("The pull request changed since it was reviewed. Refresh and try again.");
  }
  const latestBlock = mergeBlockReason(latest);
  if (latestBlock) throw new Error(latestBlock);
  beforeMerge?.();

  const methodFlag = { merge: "--merge", squash: "--squash", rebase: "--rebase" }[method];
  await exec(ghCommand, ["pr", "merge", prUrl, methodFlag, "--match-head-commit", expectedHead], {
    cwd: path,
    timeout: 120_000,
  });

  const after = await readPullRequestSnapshot(path, prUrl, ghCommand);
  if (after.state !== "MERGED" || !after.mergedAt) {
    throw new Error("GitHub did not confirm that the pull request merged");
  }
  return after;
}
