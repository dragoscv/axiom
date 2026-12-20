# Counts

*The numbers a reader asks about - tools, predicates, harnesses, verbs, error codes, packs, profiles - each with the file that is the source of truth, so a count can be re-derived rather than trusted.*

These are the counts for the current release. Where a number is enforced by a guard or a test,
that is noted; the rest can be re-counted from the named file.

| What | Count | Source of truth |
|---|---|---|
| MCP tools | 19 (6 in the default `core` set; `--tools full` adds the rest) | `packages/mcp/spec/tools.json`, `docs/reference/mcp-tools.md` |
| Built-in check predicates | 18 | `BUILTIN_PREDICATES` in `packages/checks/src/predicates/index.ts`, listed in [checks](../guides/checks.md) |
| Harnesses with a hook or proxy | 12 | [harnesses](../integration/harnesses.md) |
| Gate `--format` values | 11 (including `auto`) | `GATE_FORMATS` in `packages/mcp/src/gate-fast.ts` |
| CLI commands | 36 across 5 noun groups (`plan`, `journal`, `keys`, `hook`, `setup`) plus top-level verbs | [cli](cli.md) command map, generated from `packages/mcp/src/cli-commands.ts` |
| Error codes | the closed `ERROR_CODES` enum | `packages/schema/src/errors.ts`, catalogued in [error codes](error-codes.md) |
| Built-in check profiles | 3 (`default`, `strict`, `permissive`) | [profiles](profiles.md) |
| Command packs (base) | 3 (`core`, `shared-clone`, `house`) | `packages/mcp/src/rule-packs.ts`, [command-rules](../guides/command-rules.md) |
| Command packs (topic) | 5 (`cloud`, `kubernetes`, `database`, `iac`, `secrets`) | `packages/mcp/src/rule-packs.ts` |
| Wire kinds with a JSON Schema | one per `Kind`; published at `/schemas/v3/<Kind>.schema.json` | `packages/schema/schemas/` |
| Attestation predicates | 2 (apply, agent decision) | [spec/attestation](../spec/attestation/apply/v1.md) |

## Why some counts are deliberately not in this table

- **Predicate count** counts *built-in* predicates. A profile can add `guard.external` checks,
  where each one runs your own script; the total is unbounded and repository-specific.
- **Tool count** counts the server's tools, not the CLI verbs. They overlap but are not the same
  surface; the CLI can do things (gc, migrate, snapshot) the MCP server deliberately cannot.
- **Harness count** counts runtimes you can wire. Two of the twelve (OpenCode, ACP) are not a
  `--format` value: OpenCode uses a plugin and ACP clients run through `axiom acp-proxy`.

## Keeping a count honest

A count in prose drifts. Two habits keep it true: link the count to its source file (as the table
does), and prefer a guard when the number is a promise. The tool count and the predicate catalogue
are checked by the repo's own tests (`check-tool-parity`, the checks registry test); the CLI
command map and [cli](cli.md) are generated from one table by `scripts/gen-cli-doc.mjs`, so they
cannot disagree.
