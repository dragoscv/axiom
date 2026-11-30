#!/usr/bin/env node
/**
 * commit-msg-convention — enforce Conventional Commits on the message git is about to record, so
 * the CHANGELOG can be generated from history (release.ripple). Wired into `.githooks/commit-msg`
 * by `node scripts/install-hooks.mjs`. The rules match commitlint.config.mjs, but this check is
 * dependency-free on purpose: CI installs with `--frozen-lockfile`, so a hook that needed
 * @commitlint installed before it could judge a message would be meaningless on a fresh checkout.
 *
 * Named `commit-msg-convention.mjs`, not `check-*.mjs`, on purpose: run-guards.mjs runs every
 * `scripts/check-*.mjs` file as a guard, and this is a hook helper with a required argument.
 *
 * Only the header (first non-comment line) is judged. `Merge`, `Revert`, `fixup!` and `squash!`
 * autos are let through — git writes them, not the author.
 *
 * Usage: node scripts/commit-msg-convention.mjs <path-to-COMMIT_EDITMSG>
 */
import { readFileSync } from "node:fs";

const TYPES = new Set([
  "build",
  "chore",
  "ci",
  "docs",
  "feat",
  "fix",
  "perf",
  "refactor",
  "revert",
  "style",
  "test",
]);
const HEADER = /^([a-z]+)(?:\([a-z0-9._/-]+\))?!?: .+$/;
const AUTOS = /^(Merge|Revert|fixup!|squash!)/;

const file = process.argv[2];
if (!file) {
  console.error("commit-msg-convention: expected the commit-message path as the first argument");
  process.exit(2);
}

const header =
  readFileSync(file, "utf8")
    .split("\n")
    .find((line) => line.trim() !== "" && !line.startsWith("#")) ?? "";

if (AUTOS.test(header)) process.exit(0);

const match = HEADER.exec(header);
if (!match || header.length > 100 || !TYPES.has(match[1])) {
  console.error(`commit-msg-convention: "${header}" is not type(scope): subject`);
  console.error(`  allowed types: ${[...TYPES].join(", ")}`);
  console.error(`  header must be <= 100 characters (got ${header.length})`);
  process.exit(1);
}
