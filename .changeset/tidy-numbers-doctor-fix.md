---
"@codai/axiom-mcp": minor
"@codai/axiom-apply": patch
"@codai/axiom-checks": patch
---

AXIOM 4.0 follow-ups found by running the release checks on a real machine.

- `axiom doctor --fix`: the `bin` check (a global `axiom` that is missing or a different version
  than the running CLI) and the `hook.bin` check (a wired gate command that cannot run) now carry
  `fixable: true` and the exact `fix` command in `--json`, and `--fix` runs that allow-listed
  remedy at most once each, re-checks, and reports `before -> after` in a new `fixes` array.
  Without `--fix` nothing is executed, and a remedy that cannot be carried out is refused with a
  reason and a non-zero exit instead of pretending to have worked.
- Test budgets in `@codai/axiom-apply`, `@codai/axiom-checks` and `@codai/axiom-mcp` (the
  `gate` in-process latency budget) are now calibrated against a measured bare-node baseline, so a
  busy machine no longer fails a budget it cannot meet while the assertions stay unchanged. No
  behavioural change and no published-code change: the affected cases still fail when the
  behaviour under test breaks.
