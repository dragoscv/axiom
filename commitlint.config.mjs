// Conventional Commits for this repository, declared so the CHANGELOG and the version can be
// derived from history rather than remembered (release.ripple).
//
// CONTRIBUTING.md already asks for Conventional Commits — `type(scope): subject` — and the
// subjects in this repository follow it (`feat(apply): …`, `fix(mcp): …`, `docs(perf): …`,
// `chore(standard): …`). This file states the rule for `.githooks/commit-msg`
// (scripts/commit-msg-convention.mjs) or a local `npx commitlint` run.
//
// The rules are written out rather than inherited from `@commitlint/config-conventional` on
// purpose: CI installs with `--frozen-lockfile`, so a config that pulled a dependency in would
// need a lockfile change before the rule meant anything. The type set is the Conventional Commits
// default.
export default {
  rules: {
    "type-enum": [
      2,
      "always",
      [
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
      ],
    ],
    "type-case": [2, "always", "lower-case"],
    "type-empty": [2, "never"],
    "scope-case": [2, "always", "lower-case"],
    "subject-empty": [2, "never"],
    "subject-full-stop": [2, "never", "."],
    "header-max-length": [2, "always", 100],
    "body-leading-blank": [2, "always"],
    "footer-leading-blank": [2, "always"],
  },
};
