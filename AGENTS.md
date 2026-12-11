# AGENTS.md - axiom

The one file an agent reads before touching this repository. Keep it short: state what is
non-obvious and link to the deeper docs instead of inlining them.

## What this is

AXIOM is `@codai/axiom-mcp`, the transactional write gate for coding agents. It sits between an
agent and a repository: every write and shell command the agent attempts is judged before it runs
(the gate), and a change set the agent submits is compiled to a canonical manifest and applied as
one two-phase transaction that can be rolled back byte for byte. It ships as one published npm bin
(`axiom`, aliases `axgate` and `axiom-mcp`) carrying an MCP server, a CLI and a fail-closed
PreToolUse hook with a resident gate daemon, a native Rust hook client (`crates/axiom-hook`), a
GitHub Action (`action/`), and a VS Code extension with an `.axm` language server
(`packages/vscode-axm`, `packages/axm`). It is for anyone wiring a coding agent to a repository
that must not be damaged, and "working" means the five gates below run green with their output
shown and the repo guards pass.

## Commands

Package manager is **pnpm 12** (`packageManager: pnpm@12.3.4` in `package.json`), Node >= 22.14;
there is a `pnpm-workspace.yaml` and a `pnpm-lock.yaml`, no npm/yarn lockfile. Run from the
repository root.

```sh
corepack enable                    # activate the pinned pnpm
pnpm install --frozen-lockfile     # install deps, then pnpm approve-builds once for esbuild/biome
node scripts/install-hooks.mjs     # set core.hooksPath=.githooks (pre-commit = Biome + fast guards)
pnpm lint                          # biome check . (the only linter and formatter)
pnpm build                         # tsdown every package; run BEFORE typecheck, exports point at dist/
pnpm typecheck                     # TypeScript 7 (tsgo) per package
pnpm test                          # vitest run (coverage thresholds 85/85/80/85)
pnpm test:coverage                 # vitest run --coverage
pnpm test:mutation                 # node scripts/mutation-smoke.mjs
pnpm guards                        # node scripts/run-guards.mjs (all repo guards, parallel)
pnpm dev                           # parallel dev loop across packages (excludes the docs site)
pnpm dev:site                      # docs site dev server (Astro Starlight, apps/site)
pnpm build:site                    # build the docs site
pnpm changeset                     # record a changeset for a packages/*/src change
pnpm release                       # pnpm build && pnpm guards && changeset publish
```

## Layout

```text
packages/          the workspace: mcp, schema, canon, plan, checks, apply, axm, axm-lsp, testkit,
                   conformance, emitters-web, vscode-axm (_v1 is frozen legacy, never imported)
apps/site/         docs site (Astro 7 + Starlight); content is synced from docs/, not edited here
crates/axiom-hook/ native Rust thin client for the resident gate daemon
action/            the GitHub Action (action.yml + pr-comment.mjs)
scripts/           the repo guards (check-*.mjs + run-guards.mjs), generators, release helpers
docs/              all documentation; docs/README.md is the index
.github/           workflows, issue/PR templates, instruction files, skills
.githooks/         the git hooks (pre-commit = Biome on staged files + fast guards)
.axiom/            this repo's own gate policy and decision journal (dogfooding)
assets/            brand assets (logo, OG image)
PLAN.md            canonical tracker of decisions (D-xx) and stories (S-xxx)
TRACKER.csv        machine-readable twin of PLAN.md
```

## Invariants

Rules that are cheap to follow and expensive to get wrong. Each is enforced or stated in the repo.

- **No shell in `packages/*/src`**: `shell: true`, `exec(`, `execSync(` are banned; use
  `execFile`/`spawn` with an args array. Enforced by `check-no-shell-spawn`.
  (`.github/instructions/axiom-conventions.instructions.md` invariant 6)
- **MCP stdout is JSON-RPC only**: no `console.log`/`process.stdout.write` outside
  `packages/mcp/src/cli.ts`, `cli-main.ts` and `sea.ts`; log to stderr at `warn`. Enforced by
  `check-no-stdout`. (conventions invariant 5)
- **Error codes are a closed enum**: add the code to `ERROR_CODES` in
  `packages/schema/src/errors.ts` first; tests assert on `code`, never on message text. Enforced by
  `check-error-codes`. (conventions invariant 4)
- **One seam to the MCP SDK**: only `packages/mcp/src/adapter.ts` may import
  `@modelcontextprotocol/*` at runtime; tests may use `@modelcontextprotocol/client`. Enforced by
  `check-sdk-adapter`. (conventions invariant 9)
- **Package boundaries**: `schema`/`canon` take no `@codai/*` deps; `plan`/`checks`/`apply` take
  only `schema`+`canon`; nobody depends on `mcp`. Workspace deps are `workspace:*`; every external
  dep is `catalog:` (versions live only in `pnpm-workspace.yaml`). Enforced by
  `check-package-deps`. (conventions, Package boundaries)
- **`packages/_v1/**` is frozen**: never import from it. Enforced by `check-no-v1-imports`.
  (conventions, Canonical tracker)
- **Canonical tracker**: `PLAN.md` + `TRACKER.csv` are the single source of truth; update both in
  the same commit. Statuses are `doing`, `done`, `blocked`, `dropped` and `open` (plus the
  not-started state). Enforced by
  `check-tracker-sync`. (conventions; `docs/README.md`)
- **Changeset required**: any change under `packages/*/src` (except `testkit`) needs a
  `.changeset/*.md`; all `@codai/axiom-*` are a fixed version group. Enforced by
  `check-changeset-present`. (CONTRIBUTING.md, Changesets)
- **Keep old inputs working**: 2.x verbs stay as hidden aliases until 4.0, and `axiom.dev/v2`
  plans and old `.axiom/gate-profile.json` / `profiles/*.json` still parse. (CONTRIBUTING.md,
  README.md "Upgrading to 3.0")
- **Commits**: Conventional Commits and a DCO `Signed-off-by` trailer (`git commit -s`); stage
  explicit paths only (shared clone, never `git add -A`). (CONTRIBUTING.md, DCO and definition
  of done)
- **Biome rules are errors**: `noExplicitAny`, `noNonNullAssertion` (tests exempt), `noConsole`
  (only `error`/`warn` allowed). (`biome.json`)
- **Line endings pinned**: `.gitattributes` sets `* text=auto eol=lf` (`*.ps1` crlf, and
  `*.ledger.jsonl merge=union`). (`.gitattributes`)
- **Latest-stable policy**: when touching a dependency, bump the catalog entry to current stable;
  no alpha/beta/RC without a reason in the changeset. (conventions, Toolchain & policy)

## Where the deeper docs live

- `docs/README.md` - the index of every document, organised like the site sidebar.
- `PLAN.md` (section 2, Invariants) + `TRACKER.csv` - the canonical decisions (D-xx) and stories (S-xxx).
- `CONTRIBUTING.md` - setup, scripts, guards, the DCO, changesets and the definition of done.
- `.github/instructions/*.instructions.md` - the conventions every change follows.
- `.github/skills/` - `add-predicate`, `add-mcp-tool`, `add-golden-fixture`,
  `debug-apply-journal`, `release-axiom`.
- `docs/adr/` - architecture decisions, one file each; `docs/design/v2-architecture.md` and
  `docs/design/decisions.md` for the design.
- `docs/concepts/invariants.md` - the nine invariants every change must keep.
- The docs site is `apps/site` (Astro Starlight), deployed to `https://dragoscv.github.io/axiom/`;
  its content is synced from `docs/`, so edit `docs/*.md`, not the site copy.
