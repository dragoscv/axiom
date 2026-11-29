---
"@codai/axiom-mcp": minor
"@codai/axiom-axm": minor
---

S-1427 (4.0) - licences. Third-party notices are now derived from the **bundle graph** (the runtime
closure filtered by each package's `tsdown` `alwaysBundle` / `neverBundle` rules, so libraries
pre-bundled inside a dependency such as the MCP SDK are included), and every package that bundles
third-party code ships them: `@codai/axiom-mcp` and `@codai/axiom-axm` list `THIRD_PARTY_NOTICES.md`
in `files` and regenerate it on `prepack`. A new `scripts/check-notices.mjs` guard fails on a licence
outside the `docs/legal/license-policy.md` allow-list (fail-closed on an unknown SPDX id) and on a
bundler that does not ship notices. New `axiom licenses` verb prints AXIOM's licence, the bundled
third-party notices and the non-affiliation line. New legal notes: Rust standard-library
attribution, brand/trademark, and an explicit inbound = outbound contribution clause.
