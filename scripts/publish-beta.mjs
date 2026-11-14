#!/usr/bin/env node
/**
 * Publish the package to npm under the `beta` tag and move `latest` to match.
 *
 * `npm publish` does not touch `latest` when a `--tag` is given, so every
 * past beta needed a second, manual `npm dist-tag add` to keep `latest` in
 * sync (see #239). Both steps need interactive 2FA (npm opens a browser for
 * the OTP), so they inherit stdio and run one at a time rather than in a
 * child process pool.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function usage() {
  return [
    "Usage: pnpm publish:beta [--tag <name>] [--skip-latest] [--allow-dirty]",
    "",
    "  --tag <name>    dist-tag to publish under (default: beta)",
    "  --skip-latest   publish only; leave the `latest` dist-tag alone",
    "  --allow-dirty   publish with uncommitted changes in the working tree",
    "",
    "Reads the version to publish from package.json. Run `pnpm version" +
      " prerelease --preid beta` (or edit package.json) first.",
  ].join("\n");
}

function options(argv) {
  const parsed = { tag: "beta", skipLatest: false, allowDirty: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--tag") parsed.tag = String(argv[++i] ?? parsed.tag);
    else if (arg === "--skip-latest") parsed.skipLatest = true;
    else if (arg === "--allow-dirty") parsed.allowDirty = true;
    else if (arg === "--help" || arg === "-h") {
      console.log(usage());
      process.exit(0);
    } else {
      throw new Error(`unknown option: ${arg}\n\n${usage()}`);
    }
  }
  return parsed;
}

function run(command, args) {
  console.log(`$ ${command} ${args.join(" ")}`);
  execFileSync(command, args, { cwd: ROOT, stdio: "inherit" });
}

function sh(command, args) {
  return execFileSync(command, args, { cwd: ROOT, encoding: "utf8" }).trim();
}

const opts = options(process.argv.slice(2));

const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const { name, version } = pkg;
if (!/^\d+\.\d+\.\d+-[0-9A-Za-z-.]+$/.test(version)) {
  throw new Error(
    `package.json version "${version}" is not a prerelease (expected e.g. 0.1.0-beta.4). ` +
      "This script is for the beta channel; publish a stable release by hand.",
  );
}

if (!opts.allowDirty) {
  const status = sh("git", ["status", "--porcelain"]);
  if (status) {
    throw new Error("working tree is dirty. Commit or stash first, or pass --allow-dirty.");
  }
}

console.log(`Publishing ${name}@${version} under the "${opts.tag}" tag...`);
run("pnpm", ["check"]);
run("npm", ["publish", "--tag", opts.tag]);

if (!opts.skipLatest) {
  console.log(`Pointing "latest" at ${name}@${version}...`);
  run("npm", ["dist-tag", "add", `${name}@${version}`, "latest"]);
}

console.log(sh("npm", ["view", name, "dist-tags", "--json"]));
