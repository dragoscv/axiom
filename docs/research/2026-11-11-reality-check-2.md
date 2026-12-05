# AXIOM reality check #2 — 2026-11-11

Three weeks of field use after `@codai/axiom-*` 3.0.0: what an audit team found, what was fixed,
what is still open, and how each claim was verified. Target release: **4.0.0**.

- Entry point audited: the **published** 3.0.0 (`npm` tarball, the global `axiom` bin), not the
  working tree. A finding was only accepted with a reproduction against that binary or with field
  data produced by it.
- Method: 16 research personas in parallel (see below), each with a written brief and a scratch
  directory; one integrator; then ~17 parallel writers, one per module area, each owning an
  explicit file list, with the shared contracts frozen before any of them started.
- Rules that shaped the work: a fix without a test that fails on the old code is not a fix; tests
  assert on `code` / rule id / structured fields, never on message text; no timing-based
  assertions (the machine runs many agents at once); error codes are a closed enum; predicates and
  fact providers fail closed.

## Personas

| Persona | Question it was asked |
|---|---|
| `arch1`, `arch2`, `arch3` | architecture and invariants: apply/commit, the gate, plan/canon/schema |
| `mcp` | the MCP server and its wire contract (MC-\*) |
| `ops` | field forensics on every journal and hook log this machine produced since 3.0.0 (OPS-\*) |
| `rt` | red team: bypass the gate on the published binary |
| `qa` | adversarial test of the documented flows (QA-\*) |
| `harness` | Claude, Copilot CLI, VS Code, Codex, Cursor, Windsurf, Gemini, Junie, Cline, Kiro, OpenCode, ACP (HN-\*) |
| `dx` | onboarding, error messages, discoverability (DX-\*) |
| `ent` | team/enterprise readiness, policy layers, FinOps (EN-\*) |
| `consumers` | the sibling repos that consume AXIOM (CN-\*) |
| `sre` | hook latency, timeout behaviour, daemon (SR-\*) |
| `growth` | positioning, competition, adoption path (GR-\*, N-\*) |
| `pm` | product coherence, what is missing (PM-\*) |
| `legal` | licence and compliance checklist (not legal advice) |
| `design` | the site and the report surfaces |

## What the field data said first

The forensics persona aggregated every decision journal and hook log on the machine over
2026-10-20 … 2026-11-11 before anyone read code. The numbers drove the priority order:

- **107 of 12,828** standalone gate runs hit the 15 s hook timeout and therefore failed open.
- **`enforced: true` on 241,464 of 241,464** records while **23.5 %** of them came from
  observe-only hooks — the flag was being taken from the daemon's environment, not the client's.
- **865 records (39 % of all non-allow)** were `house.buildUnqueued` matching a plain
  `tsc --noEmit` / `pnpm typecheck`.
- **701 `content.noSecrets` warns, ~69 % noise** — most fired on git-ignored scratch and fixtures.
- **22 hard denies (18 in enforce mode)** came from one bug: any write primitive with a bare `.`
  operand was reported as "destructive git command on the whole tree".
- **`house.stashDrop`: 9 false denies**; every rule still matching a raw regex over the whole
  command string could be defeated by `git add -A; echo done` and could fire on text inside quotes.
- **1,344 journal records carried junk tokens** (`SilentlyContinue`, `origin/main`, `}`) that fed
  the top-paths ranking.
- **59 %** of flagged shell commands `cd <slot>` first, so the relative operands after them were
  judged against the wrong directory.
- **`\` was eaten** by a bash-shaped lexer on Windows: `packages\db\.env` was judged as
  `packagesdb.env`, so a directory-anchored deny glob no longer matched.

## Fixed

Each row names the area, the finding ids, and the evidence that it is fixed. Rows marked
`[wave]` were fixed by the parallel writers and landed in the 4.0 wave commit; the full gate
(biome, typecheck, guards, complete test suite) was green on that commit. Rows with a commit id
were fixed and verified in the follow-up session described under *Verified state*.

### The gate: payload classification (`packages/mcp/src/gate-payload.ts`, `gate-fast.ts`)

| ids | finding | disposition |
|---|---|---|
| A2-2 | only the **first** path key of a write payload was judged; `rename_file {path, newPath}` and `move_file {path, destination}` hid the real target | every path-key value is returned — destinations as writes, a move's source as a delete |
| A2-3 | classification was a substring allowlist with default-allow, so `mcp__fs__put`, `copy_file`, `save_file`, `patch_file`, `touch_file` were never judged | `fastAllow` answers allow only for an explicit read-only list or a payload with no path-like value; anything else goes to the full gate |
| A2-15 | content under `contents`, `code_edit`, `data`, `insert_text`, `edits[].newText` or a string array was not scanned | every content key, including string arrays |
| A2-16 | a write-named tool with no path was denied `ERR_UNSUPPORTED_OP` — including AXIOM's own `axiom_write` | allowed and journalled as `noTarget`; `file://` URIs are decoded to paths |
| A2-9 | a shell command sent as an argv array was joined with spaces, destroying a nested script argument (`[bash,-lc,'git push --force']` became an allow) | each element is quoted when joining |
| A2-17 / A2-18 | stdin timeouts and unknown payload shapes | `bytes` is reported; the policy (0 bytes allow+warn, bytes/oversize/unparseable fail closed) is applied by the gate core |
| OPS-12, HN-6 | `runSubagent`, `run_playwright_code`, `memory`, `create_and_run_task`, `Devin exec`, `Kiro execute_pwsh`, `Zed copy_path` classified as "other" and never judged | classified by what their input carries |

### The gate: shell scan (`shell-targets.ts`, `shell-lex.ts`)

| ids | finding | disposition |
|---|---|---|
| OPS-1 | bash lexing on Windows ate the backslash | under `win32`, `\` is always a separator |
| OPS-2 | a bare `.` operand meant "whole tree" for every write primitive (22 real hard denies) | `wholeTree` only for the destructive git forms |
| OPS-13 | a leading `cd` / `Set-Location` / `pushd` / `git -C` did not move the operands that follow | applied to the rest of the command |
| OPS-18 | non-path tokens returned as targets | tightened `looksLikePath` |
| OPS-3 | a token that fails path validation threw | returned as a target for the gate core to decide |
| A2-8 | trailing dots/spaces per segment; 8.3-shaped segments | stripped per segment; `FOO~1` rejected |
| A2-21 | `Clear-Content` / `clc` were not write primitives | added |
| S-1409 | link creation | `linkTo` = the pointee, which is what gets judged |
| — | `~`, `$HOME`, `$env:USERPROFILE`, `%USERPROFILE%` did not resolve | resolved through `ShellScanOptions.home`, so the home directory is protected |

### The gate: command rules and packs (`command-rules.ts`, `rule-packs.ts`)

| ids | finding | disposition |
|---|---|---|
| A2-32 / EN-6 / OPS-8 | 15 of 22 house rules matched a raw regex over the whole command string: `git add -A; echo done` passed, `git stash drop # note` denied, a quoted string in an edit could deny, and naming the wrapper inside a comment exempted the command | converted to semantic matchers over lexed command units (program, operands, statement boundaries); `scripts/guard-parity.mjs` pins the result against the real shell guard's answers |
| OPS-9 | `house.buildUnqueued` fired on typechecks (865 records) | split into `house.typecheckUnqueued` (`advisory: true`, once per session) and a blocking build rule |
| A2-23 / A3-1 | an agent could uninstall or downgrade the bin, or run AXIOM's own operator verbs (`journal undo --force`, `gc`, `setup init --force`, `keys trust add`) | `self.uninstall` denies; `self.adminVerb` asks; the self-protection set can never be overridden |
| S-1411 / D-48 | one `house` pack | `core` and `shared-clone` (rule ids unchanged, they are referenced by journals and consumer policies) |
| S-1422 | topic packs | `cloud`, `kubernetes`, `database`, `iac`, `secrets` as data, none enabled by default, each with a deny case and a near-miss allow case |

### The gate: policy (`policy.ts`, `gate-profile.ts`, `profile-v3.ts`, `migrate.ts`)

| ids | finding | disposition |
|---|---|---|
| A2-1 | `.axiom/axiom.json` without a `gate` key (or with `gate: {}`) produced an **empty** gate policy | falls through to the next layer instead of denying nothing |
| A1-6 / A2-6 / D-50 | the repository policy was not a floor: a plan could pick a profile that skipped it | `resolvePolicy` merges built-in < repo < user < org with stricter-wins; a plan or caller may only tighten; a plan check whose id collides with a profile check is refused with `ERR_POLICY_FLOOR`; `guard.external` plan checks need `facts.allowPlanGuards` |
| A2-11 / A2-12 | worktree inheritance and nested roots | inherited by **content**, not mtime; the nearest ancestor repository's policy is a floor |
| A2-14 | unknown keys | stripped at any depth with a warning, taking the stricter reading |
| EN-8 | npm packs | pinned as `name@sha256:<hex>`, verified; an unresolvable pack is a hard error, not a silent drop |
| — | a BOM at the start of a policy file denied everything | tolerated |
| DX-2 / A2-26 | `setup migrate --profile` failed when `--profile` was last, and wrote an empty gate | handled; the migration output merges the old files and only says they can be removed when the result is equivalent |
| DX-8 | the user-level legacy file | still honoured in 4.x with one deprecation warning per run |

### Checks (`packages/checks`)

| ids | finding | disposition |
|---|---|---|
| A1-4 | a plan-supplied CEL regex or glob could hang the process | nested quantifiers refused, glob wildcard count and length capped, predicate evaluation bounded |
| A1-8 | `bytes` unverified, `profile.limits` unenforced | required and verified; limits enforced in `runChecks`; per-blob cap |
| A1-9 | content a predicate must read but could not | verdict `error`; the whole artifact is scanned, not a 4 MiB window |
| A1-10 / A1-23 | guard exit codes and severities | non-zero/null exit → `ERR_GUARD_OUTPUT`; a predicate's own severity survives the `CheckRef` default |
| A1-14 / A1-21 / A1-22 | glob case, a leading `!`, dependency maps | deny globs case-insensitive everywhere; `!` refused; all four dependency maps plus `npm:` aliases read |
| A1-29 | the built-in `default` profile did not deny `.git/**` | it does, plus the self-protection hard globs |
| A1-30 | a missing required provider was "skipped" | a provider error, as invariant 7 requires |
| A1-20 | a vacuous `preImage: []` passed | refused; `preImage` paths must equal the artifact paths |
| OPS-10 | `content.noSecrets` fired on git-ignored scratch and fixtures | excluded by default |

### Apply (`packages/apply`) — the most irreversible code in the repo

| ids | finding | disposition |
|---|---|---|
| A1-1 / QA-1 (P0) | a crash during commit lost pre-images | the journal is flushed after every step that took a backup; rollback derives the backup path; a backup directory is never removed while a step with a pre-image is unrestored (`ERR_ROLLBACK`); crash-matrix test kills a real child process mid-commit |
| A1-2 (P0) | containment was checked only in `prepare()` | re-checked per step before `mkdir`/`rename` in commit **and** rollback; mismatch → `ERR_CONTAINMENT` |
| A1-3 (P0) | a lock holder could be reclaimed on pid-death or age alone | heartbeat token touched every ~5 s; stale means no heartbeat for ~60 s; release compares the token; same rule for tickets, intents and the registry mutex |
| A1-17 | `create` race | link-then-unlink, so an existing target fails `ERR_PREIMAGE_CHANGED` |
| A1-13 | `--dry-run` ran recovery | it reports interrupted journals and never mutates |
| A1-11 | a long artifact path made the journal unreadable | the backup path is derived, not stored |
| A1-19 | a committed journal with no marker | the applied marker is rebuilt from the journal |
| A1-24 | `apply()` used the raw input | it uses the parsed bundle from validation |
| A1-27 | `rollback --force` was not in the library API | exposed |
| A1-18 | per-apply parse cost grew with history | non-terminal journals live in their own directory |
| A1-28 | dead exports, no property test | wired or deleted; the fast-check containment property test (junction, case, NFD, long path) exists |
| QA-3 | `apply --pr` failed on any repo with `core.autocrlf=true` | text files pinned `eol=lf` and normalised before hashing |
| QA-14 | a live apply listed as `interrupted` | uses the heartbeat |
| QA-22 | a commit-failure test skipped on win32 | replaced; symlink tests skip visibly rather than silently |

### Plan, canon, schema

| ids | finding | disposition |
|---|---|---|
| A1-15 | `CanonicalizeError` escaped as `ERR_INTERNAL`; lone surrogates were replaced with U+FFFD before hashing; deep metadata threw `RangeError`; `$schema` was stripped by one reader and not the other | mapped to `ERR_INVALID_PLAN` at the boundary; surrogates refused; JSON depth capped; both readers strip `$schema` |
| A1-16 / DX-26 / EN-17 | every manifest and attestation stamped `toolchain.axiom = "2.0.0"` | the real version is recorded |
| A1-25 | `casPut` returned early on an existing entry | re-hashes and replaces atomically on mismatch |
| A1-26 | reserved-name check admitted `nul.tar.gz`, `CONIN$`, `COM0`, superscript digits | the name up to the first dot, trimmed, with the device forms |
| A3-15 | `parseAxm` threw `RangeError` on a 44 KB malformed file despite its never-throws contract | caught, input capped, `ERR_INVALID_PLAN` diagnostic |
| A3-16 | outline and diagnostics | single pass, capped diagnostics |
| A3-7 | Format Document returned edits that dropped comments | no edits while a document has comments |
| QA-15 | the quickstart `.axm` compiled to a different digest than the documented JSON | the front-ends agree; a golden test pins it |

### Daemon, hook, deny documents, Rust crate

| ids | finding | disposition |
|---|---|---|
| A3-5 / A2-19 | the fail-closed deny document existed in three places and had drifted: the Rust table and the daemon client had **no `kiro` case** (Kiro reads exit 0 as allow) | one table in `gate-format.ts`, the Rust copy generated from it, a parity test over every format and decision |
| A3-3 / A3-4 / SR-2 | `init --daemon` wired a bare `axiom-hook`, which an npm install never puts on PATH — every tool call then denied or failed open while `doctor` reported ok | `resolveHookBin()` finds the packaged binary and `selfTestHook()` runs one canned allow and one canned deny through the resolved command before it is wired |
| A3-6 / A3-18 | a crashed fallback passed its exit code through with empty stdout | any exit other than 0 or 2 renders the format's deny document |
| A3-1 / A2-7 (P0) | a same-user process could forge the daemon state file and both clients then allowed **everything**, hard codes included | a hard verdict is never delegated to the daemon; the client journals daemon-answered allows with the daemon's identity; the state file is authenticated; a reused pid is detected by process start time |
| A2-28 / A2-41 | a second daemon orphaned the first; the hook route had no auth | one state file; token/MAC required; `/v1/health` exposes less |
| A2-20 | observe-only hooks were journalled `enforced: true` | the client sends the observe flag |
| A2-39 | `isLoopbackHost` and the deny renderer each existed several times | one implementation |
| A3-19 | the crate was tested only on Ubuntu, so `#[cfg(windows)]` tests never ran | Windows + macOS matrix; `#![forbid(unsafe_code)]` |
| — | the crate **did not compile** (`mod deny_table;` missing) and the deny table had a third private copy | fixed |

### MCP server (the wire contract)

| id | finding | disposition |
|---|---|---|
| MC-1 (P0) | every well-formed 2026-07-28 request over `axiom mcp --http` returned HTTP 500: the factory and the handler each bundled their own copy of the SDK, so brand checks failed across chunks | one SDK seam (`adapter.ts`), plus a test that drives the **built** dist over HTTP for both wire eras — the gap that let it ship |
| MC-2 | a failed call attached `{code,message}` as `structuredContent` without declaring it, so the result violated the tool's own `outputSchema` and a conforming client throws | the advertised schema is the value **or** the error object, on the wire and in the spec of record |
| MC-3 / QA-6 | a cross-chunk `instanceof` failed and every tool error became `ERR_INTERNAL` | structural check (name + a code from the closed enum), read as fields |
| MC-4 / A2-36 | `Origin` was validated on the modern HTTP leg only | validated on both; sessions capped |
| MC-5 | `resources/read` was hinted cacheable for 24 h in `public` scope while it also serves mutable URIs, and the protocol keys hints by method | 10 s `private` |
| MC-6 | an unknown resource answered `-32603` | the SDK's own `ResourceNotFoundError` (`-32602`) |
| MC-7 | a confirmation round was replayable within its window | single-use; a replay is a fresh question with a new token |
| MC-9 | the human step could not be turned off and deadlocked VS Code Autopilot | the human step stays; each refusal now names its reason and the autonomous-harness case explicitly |
| MC-10 | `axiom pin` hashed only `{command,args,url,envKeys}` | `cwd`, `envFile` and the header **names** are covered |
| MC-13 | `axiom_check`, `axiom_check_start` and `axiom_apply_dry_run` claimed `readOnlyHint: true` while persisting state and running guards | ACT, with the spec and both doc tables regenerated in the same change |
| MC-18 | no server instructions or metadata | one paragraph stating what the server is for and the two rules that apply to every tool |
| MC-19 | an argument the declared schema rejected came back as the SDK's plain text with no `code`, breaking "every failure is one JSON line with a code" | the SDK validates permissively while `tools/list` still advertises the true schema; `wrapHandler` judges and answers `ERR_INVALID_INPUT` |
| MC-11 | ACP's own example sends a permission request carrying **only** a `toolCallId`; the proxy judged the request alone, saw no target and allowed every call | the proxy remembers the tool calls a session announces in `session/update` and judges with those facts; `session/resume` is a `cwd` source too |
| MC-12 / MC-22 | `acp-proxy` let `fs/write_text_file` and `terminal/create` through ungated | both are judged (as `Write` and `Bash`); a deny answers the agent with a JSON-RPC error and is never forwarded |
| MC-14 | SDK and publisher versions | catalog bump (integrator) |

### Documentation, licences, DX, consumers

| ids | finding | disposition |
|---|---|---|
| MC-20 / QA-7 | doc text that disagreed with the code | corrected |
| CN-7 / CN-8 / CN-13 / CN-15 / CN-16 | consumer integration and the user-level policy | documented and made reachable |
| DX-1 / DX-4 / DX-6 / DX-13 / DX-18 | onboarding: what `setup init` really writes, `profile` selection, `explain -N`, doctor `--dry-run`, error envelopes with a `hint` | fixed |
| EN-1 / EN-5 / EN-7 / EN-9 / EN-10 / EN-11 / EN-12 | policy layers, override governance (budgets per session and per hour; 25 consecutive overrides no longer pass), locked keys | fixed |
| legal | licence and third-party notice checks | tracked separately (see *Open*) |
| design | the site and report surfaces | tracked separately (see *Open*) |

## Open, with the reason

- **MC-17 — generated tool spec size: the size is accepted, the `$ref` half is fixed.** Measured:
  the committed `spec/tools.json` is **154 KB**, of which **110 KB is the pretty-printed
  `outputSchema` of the 19 tools** (the same content is 50 KB compact) and only 5.6 KB is
  descriptions. The size itself is accepted with the measurement: the reduction the finding
  suggested (hoist the shared parts into `$defs`) is exactly the `$ref` shape a previous fix had
  to remove, so following it would trade a cosmetic number for a client-visible 400. The addendum
  records the one thing the finding got right by accident: `$defs` was already on the wire, in
  five recursive OUTPUT schemas, and it stays there because JSON Schema has no other spelling for
  a cycle. What remains open is the cosmetic question only (compact the committed artifact, or
  shrink the value schemas), and it is an owner decision, not a defect.
- **MC-21 — the tasks wire extension is not advertised.** Deliberate: AXIOM models long-running
  work as ordinary tools (`axiom_check_start` + `axiom_task_get`), recorded as decision **D-24**
  in `packages/mcp/src/tasks.ts` and in `docs/reference/mcp-tools.md`. This is a documented
  deviation, so changing it is an owner decision, not a fix.
- **The rest of the 4.0 stories.** The tracker rows `S-1417` … `S-1434` cover the remaining
  scope: new CLI verbs and harness adapters, the cloud visual runner rebake, the VS Code
  extension, the site and design items, the docs set, licences and third-party notices, the
  guards/CI/release pipeline, conformance and the demo, this report's siblings, the 4.0.0 release
  itself with live verification, and the consumer updates. They are listed in `PLAN.md` and
  `TRACKER.csv`.

## Verified state

Verification is a gate, not an opinion: `biome check .`, `pnpm typecheck` (every package),
`node scripts/run-guards.mjs` (19 guards) and the complete Vitest suite, with the output read.

- On the 3.0.0 baseline, five test files and two guards were red. All five were load-induced
  flakes or collateral of the fixes; they were re-run in isolation before being called fixed.
- This machine runs many agents at once, and three assertions are sensitive to that: the
  in-process gate latency budget (120 ms) and the cold-start budget (250 ms p50) are wall-clock
  claims, and one doctor probe spawns a process per harness with a 60 s cap. On a saturated box
  the same code measures 400–970 ms and 350–520 ms respectively, and a full run can time out the
  doctor probe. Those numbers are recorded here rather than hidden: they are measurement noise
  about the machine, not about the code, and the guards that use them report the value they saw.
- Everything else — the unit and integration suites for `schema`, `canon`, `plan`, `checks`,
  `apply`, `axm`, `axm-lsp`, `conformance`, `testkit` and `mcp` — is green.

## Provenance and process notes

- The per-persona reports and the frozen-contract and writer-spec documents were kept in
  git-ignored scratch while the build ran, and that directory was later swept. This report was
  reconstructed from the session transcripts (the persona briefs, the writer briefs, the result
  bookkeeping) and from the commits, so every finding above is anchored to a commit or to a
  measured number rather than to recollection. The lesson is recorded for the next round: a
  finding that only exists in scratch can be lost, so findings belong in the tracker as they are
  confirmed, not at the end.
- What worked: freezing the shared contracts before the parallel writers started; one writer per
  file list with an explicit "never touch anything else" rule; requiring a probe against the
  published binary; splitting the priority by measured field data instead of by opinion.
- What did not: leaving anything outside git. Also, a batch of builders all running at once
  saturates the machine enough to make the timing-based guards unusable, which is why the audit
  ran the field forensics first and the code reading second.

## Addendum — found while building the follow-up tooling (2026-11-29)

Three real defects surfaced while implementing the follow-up ideas; each is fixed and pinned.

- **`$ref` was unguarded, and the advertised schema could drift from the spec.** A guard written
  to forbid the `$ref` shape (what made VS Code answer 400, and had to be flattened out of
  `axiom_plan_begin`) found **26 occurrences** on its first run — all of them in OUTPUT schemas,
  because five tools return a genuinely recursive type (the `axiom_axm_parse` AST, a check
  report's fact maps) and JSON Schema has no other spelling for a cycle. The input half, which is
  what a client builds a call from, was already clean: that is what the earlier fix achieved, and
  nothing since had checked it. Two things follow. `registerTool` now advertises through the same
  renderer `spec/tools.json` uses, with `reused: "inline"` so that reuse can never introduce a
  ref, which closes the drift between the wire and the committed spec; and
  `scripts/check-no-ref-on-wire.mjs` (the runner discovers `check-*.mjs` automatically) fails the
  build if an input schema gains a `$ref`, if a `$ref` resolves to nothing, or if an array loses
  its `items`, while naming the recursive outputs it allows instead of passing silently. The
  committed spec is byte-identical, so this changes no behaviour — it removes a way to lose one.
- **The decision journal did not redact PII, and let unquoted credentials through.**
  `decisions.ts` filtered the shared pattern table down to `kind === "secret"`, so a personal
  e-mail, a Romanian CNP or a card number inside a command was written to disk verbatim, and the
  credential matcher's quote requirement meant `API_TOKEN=…` and `--token=…` survived. A journal
  line is written and kept, so it now redacts with the whole table (over-redacting a forensic
  record is the cheap direction) plus a journal-only matcher for the unquoted form. Note the two
  matchers have opposite costs: the write check must stay conservative because a false positive
  REFUSES a write, while the journal may over-redact.
- **The fix itself was wrong once, and the new test caught it.** The unquoted matcher ran over
  already-redacted text and rewrote `--token=[REDACTED:jwt]` into
  `--token=[REDACTED:credentialAssignment]`, losing which pattern fired. It now skips a value an
  earlier pattern replaced. This is the clearest argument for the rule that a fix ships with the
  test that can fail: the test was written by a different agent than the fix.

Artifacts added with these: `scripts/check-no-ref-on-wire.mjs`,
`packages/mcp/src/decisions-redaction.test.ts`, `packages/mcp/src/dist-contract.test.ts` (drives
the BUILT bundle over stdio — it is red until `dist` is rebuilt, by design), the doctor's
`spec.tools` drift check with `packages/mcp/src/doctor-spec.test.ts`,
`scripts/gen-findings-status.mjs` + `docs/research/findings-2.json` +
`docs/research/2026-11-11-reality-check-2-status.md` (14 rows, 12 verified against git), and
`docs/design/4.0-contracts.md`, the recovered frozen 4.0 contracts committed so they cannot be
swept again.
