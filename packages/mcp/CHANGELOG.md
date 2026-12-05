# @codai/axiom-mcp

## 4.0.0

### Major Changes

- e864d0b: AXIOM 4.0 — the outcome of reality check #2 (three weeks of field use after 3.0.0).
  
  - One policy resolver for the gate, the post hook, `doctor`, `stats`, `explain`, `fleet` and
    `check` / `apply`; the repository policy is a floor that a plan or a caller can only tighten.
  - Built-in protection of AXIOM's own files and wiring in every mode.
  - `setup init` writes `.axiom/axiom.json` with the portable `core` pack; the shared-clone
    workflow rules are an opt-in pack (`house` stays as an alias for both).
  - Crash-safe apply (journal flushed per step, heartbeat lock, containment re-checked at commit).
  - Verifiable decision journal, session undo on by default, governed overrides.
  - MCP: an argument the declared input schema rejects is a coded tool error
    (`ERR_INVALID_INPUT`) like every other failure, instead of the SDK's plain-text
    "Input validation error: …" with no `code`. `tools/list` still advertises the true schema.
  - `acp-proxy` also judges the agent's own client requests — `fs/write_text_file` as `Write` and
    `terminal/create` as `Bash` — and answers a denied one to the agent with a JSON-RPC error
    instead of forwarding it.
  - `acp-proxy` remembers the tool calls a session announces in its `session/update` notifications:
    ACP's example sends only a `toolCallId` in the permission request, which previously meant "no
    target, allow". `session/resume` is now a `cwd` source too.
  - **The `$ref` invariant is now enforced, and the advertised schema cannot drift from the spec.**
    The tool catalogue carries a `$defs` block plus `$ref`s — but only in the OUTPUT schemas of the
    five tools whose result type is genuinely recursive (the `axiom_axm_parse` AST, a check report's
    fact maps); JSON Schema has no other spelling for a cycle. Every INPUT schema is already
    self-contained, which is the half a client builds a call from and the half a previous fix had to
    flatten out of `axiom_plan_begin` because Gemini rejects a `$defs` loop and VS Code unrolls a
    `$ref` array into `{ "type": "array" }` with no `items` (a 400). `registerTool` now advertises
    through the same renderer `spec/tools.json` uses, with `reused: "inline"` so reuse can never
    introduce a ref, and a new guard (`check-no-ref-on-wire`) fails the build if an input schema
    gains one, if a `$ref` resolves to nothing, or if an array loses its `items` — naming the
    recursive outputs it allows instead of passing silently. The committed spec is byte-identical.
  - **The decision journal redacts PII and unquoted credentials.** It filtered the pattern table to
    `kind === "secret"`, so an e-mail, a CNP or a card number in a command was written to disk
    verbatim, and the credential matcher's quote requirement let `API_TOKEN=…` / `--token=…` through.
    The journal now uses the whole table (a record that is written is gone; over-redacting is the
    cheap direction) plus a journal-only matcher for the unquoted form.
  
  `apiVersion` stays `axiom.codai.ro/v3`. See `MIGRATION.md` for the 3 → 4 behaviour table.

### Minor Changes

- de2c897: S-1427 (4.0) - licences. Third-party notices are now derived from the **bundle graph** (the runtime
  closure filtered by each package's `tsdown` `alwaysBundle` / `neverBundle` rules, so libraries
  pre-bundled inside a dependency such as the MCP SDK are included), and every package that bundles
  third-party code ships them: `@codai/axiom-mcp` and `@codai/axiom-axm` list `THIRD_PARTY_NOTICES.md`
  in `files` and regenerate it on `prepack`. A new `scripts/check-notices.mjs` guard fails on a licence
  outside the `docs/legal/license-policy.md` allow-list (fail-closed on an unknown SPDX id) and on a
  bundler that does not ship notices. New `axiom licenses` verb prints AXIOM's licence, the bundled
  third-party notices and the non-affiliation line. New legal notes: Rust standard-library
  attribution, brand/trademark, and an explicit inbound = outbound contribution clause.

### Patch Changes

- Updated dependencies [de2c897]
  - @codai/axiom-axm@4.0.0
  - @codai/axiom-apply@4.0.0
  - @codai/axiom-canon@4.0.0
  - @codai/axiom-checks@4.0.0
  - @codai/axiom-plan@4.0.0
  - @codai/axiom-schema@4.0.0

## 3.0.0

### Major Changes

- 9122967: v3 wire identity and one policy file (D-41, D-42).
  
  - New canonical `apiVersion: "axiom.codai.ro/v3"` for every document AXIOM creates (Plan, Manifest,
    CheckReport, ApplyResult, Profile, RepoSnapshot); `"axiom.dev/v2"` keeps parsing through 3.x and a
    2.x plan still compiles to its 2.x digest. New plans therefore have new `planDigest`/`manifestDigest`
    values (golden fixtures re-pinned; `plan-basic-v2` pins the 2.x digest). Schema exports
    `API_VERSION_V2`, `API_VERSIONS`, `isLegacyApiVersion`. JSON Schema `$id`s move to
    `https://dragoscv.github.io/axiom/schemas/v3/`.
  - Attestation predicate URIs move to `https://dragoscv.github.io/axiom/spec/...`
    (`AXIOM_APPLY_ATTESTATION_V1`, `AGENT_DECISION_V0_1`, build type, builder id); the 2.x URIs stay
    exported as `*_LEGACY`.
  - `.axiom/axiom.json` (`version: 3`, `gate`, `checks`, `extends`): `loadAxiomConfig` with
    relative-file, `axiom:<pack>` and installed `@codai/axiom-pack-*` extends, union of
    deny/ask/hard/allow, cycle/depth → `ERR_INVALID_PROFILE`, version > 3 → `ERR_PROFILE_VERSION`,
    unknown keys warn. `loadProfile(name, { config })` reads its `checks` section. `migrateProfile`
    folds `.axiom/gate-profile.json` + `.axiom/profiles/<name>.json` into it without deleting them.
    New `AxiomConfig` JSON Schema.
- 9122967: 3.0 CLI and features (D-43, D-45, S-1309..S-1316):
  
  - Noun command groups from one command table (`plan`, `journal`, `keys`, `hook`, `setup`) with the old verbs as hidden aliases until 4.0; per-command `--help`; usage errors print only the command's usage (`ERR_USAGE`); missing files are `ERR_NOT_FOUND`, malformed plans `ERR_INVALID_PLAN` with line/column; ASCII-only human output; `axgate` second bin.
  - New commands: `axiom explain`, `axiom setup suggest-profile`, `axiom setup doctor --fleet`, `axiom journal replay`, `axiom report` (self-contained HTML), `axiom pin [--check]` (MCP config pinning), `axiom acp-proxy`, `axiom setup migrate --profile`, `axiom setup init --dry-run`, `axiom gc --decisions-older-than`.
  - Decision journal: stable `id`, `enforced`, `profile_decided`; secrets in `command` / `override_reason` / `reason` redacted; the username is hashed unless `AXIOM_JOURNAL_USERNAME=1`.
  - Session budget rule (`sessions.budget`), outside-root writes captured for `axiom undo`, doctor reads the real hook timeout, checks node on PATH and flags protocol-1 daemons.
- 9122967: Harness wiring for 3.0: `axiom init --harness kiro` (`.kiro/hooks/axiom-gate.json`, PreToolUse
  `write|shell|@mcp`, `--format kiro`) and `--harness opencode` (`.opencode/plugins/axiom-gate.js`,
  fail-closed `tool.execute.before` plugin), both picked by `--harness auto`; `axiom init --dry-run`
  (I-19) prints the unified diff of every write and writes nothing; the ACP adapter
  (`acpPermissionDecision`, `runAcpProxy`) for Agent Client Protocol clients. Hook commands that run
  through `powershell -Command` / `bash -c` on exit-2-only harnesses (VS Code Local, Windsurf/Devin)
  now map a crash or missing node to exit 2; Codex `commandWindows` is the bare `axiom.cmd gate …`;
  Windsurf/Devin also gate `pre_mcp_tool_use`; the Junie user-level snippet pins `--root`.
- 9122967: Security hardening from the 2026-10-19 reality check (D-41, S-1301..S-1308, S-1313):
  
  - **Gate.** One shell lexer (`shell-lex.ts`) splits on newlines, strips quotes and PowerShell backticks, folds git global options and decodes `-EncodedCommand`. Force push, reset --hard, clean -f and worktree remove --force are detected semantically (`-uf`, `+refspec`, `--mirror`, `git -C . push -f`, ...). New `house.pushDelete`, `house.stashDrop`, `house.undecodable`. Every command rule is evaluated: a hard code wins regardless of order. Whole-tree `git clean` / `reset --hard` is `git.destructiveTree` (hard when reset/clean are) and is judged before containment. Globs are case-insensitive on Windows/macOS, 8.3 short names are refused, `\\?\` system paths are recognised.
  - **Overrides.** `axiom-override: <reason>` is read only from explanation/goal/description/reason or a trailing shell comment outside quotes and heredocs; never from file content or an apply_patch body; the reason needs ≥ 3 words and ≥ 12 letters. Every relaxed decision is journaled.
  - **Profiles.** Unknown keys warn instead of denying; `version` newer than the binary → `ERR_PROFILE_VERSION`; broken profiles → `ERR_INVALID_PROFILE`; profile errors are never covered by `--fail-open`. A linked worktree inherits the main clone's profile when its own is missing or older. `axiom init` writes enforce + the house pack + four hard codes.
  - **Daemon protocol 2.** Mandatory per-start key, HMAC-signed responses, nonce, no bearer, argv allowlist, payload roots checked after normalisation, bounded body; protocol-1 clients get 426 and spawn.
  - **Apply.** `.axiom/` is reserved under any case / NFC / 8.3 / junction alias (`ERR_PATH_RESERVED_DIR`); journal backup paths are contained (`ERR_JOURNAL_CORRUPT`); rollback is a no-op on an already rolled-back digest, refuses drift (`ERR_PREIMAGE_CHANGED`, `force`) and missing backups (`ERR_ROLLBACK`); dry-run writes nothing.
  - **Plan / checks.** A `ref` CAS hit is re-hashed (`casGetUnverified` is the raw reader); pre-image and repo-fact reads no longer follow junctions out of the root.
  - **Misc.** Empty stdin allows with a warning (oversize stays fail-closed); JSON parse errors never echo the payload; `noSecretsExclude` for PII-class findings; `create_and_run_task` is scanned; rename/move/mkdir tools are writes; Claude denies emit only `hookSpecificOutput`; Junie gets `ask`; new `kiro` format.
- 9122967: 3.0 (D-43 / D-45, S-1312 / S-1319):
  
  - **mcp — core toolset by default.** `createServer` / `serverFactory` take `toolset: "core" | "full"`;
    `core` (default) serves `axiom_write`, `axiom_status`, `axiom_rollback`, `axiom_check`,
    `axiom_apply`, `axiom_apply_dry_run`; `full` serves every tool. `parseToolset(value)` parses the
    `--tools core|full` flag (`ERR_USAGE` otherwise). `spec/tools.json` and `spec/codai-tools.json`
    mark each tool `"toolset": "core" | "full"` (codai spec format version 3.0.0).
  - **mcp — emitters-web is no longer bundled.** `template` sources need an emitter loaded with
    `--emitter <pkg>` (`loadEmitters(specs, root)`: package name resolved from the root's
    `node_modules`, or a path). Without one they fail `ERR_EMITTER_UNKNOWN` with
    `details.hint` "install @codai/axiom-emitters-web and pass --emitter @codai/axiom-emitters-web".
    `axiom://emitters` is empty by default.
  - **axm — language server merged in.** `@codai/axiom-axm/lsp` (+ bin `axm-lsp`) is the `.axm`
    language server; the main entry stays LSP-free. Fixed: a plan named `meta` (or any keyword) no
    longer mis-lexes its body as a JSON block; `KEYWORD_IMAGES` is exported.
  - **axm-lsp — deprecated.** Thin re-export of `@codai/axiom-axm/lsp` for 3.x; not published for 4.0.
  - **emitters-web** — banners derive from `WEB_EMITTER_VERSION` (`generatedBanner`); exports
    `emitters` for `--emitter` loading.

### Patch Changes

- 72f61e3: Close CodeQL `js/file-system-race` findings: `gitDirs`, the index stat check, session-guard
  `hashFile`, undo pre-images and the fleet profile probe now open the file first and verify /
  read through the held descriptor, so the checked file is the file that is read.
- Updated dependencies [9122967]
- Updated dependencies [9122967]
- Updated dependencies [9122967]
  - @codai/axiom-schema@3.0.0
  - @codai/axiom-canon@3.0.0
  - @codai/axiom-checks@3.0.0
  - @codai/axiom-axm@3.0.0
  - @codai/axiom-apply@3.0.0
  - @codai/axiom-plan@3.0.0

## 2.7.0

### Minor Changes

- 6415a8c: Gate profile `ask` globs: a write (or shell operand) matching one is not denied but handed to the human — `path.ask` with `permissionDecision: "ask"` on `auto`/`claude`/`copilot`/`vscode`, a plain deny on formats without an ask prompt (fail-closed). Every deny wins (`deny`, `allow`, `noSecrets`, `maxBytes`, `steer: "require"`, session rules); `record`/`shadow` journal the verdict as `ask`. `axiom doctor` fails `bin.profile` when a profile uses `ask` but the global bin is older than 2.7.0 (its strict schema would deny every write).
- 3970fb4: Gate profile relaxation knobs for autonomous agents (S-1221): `mode: "warn"` turns every deny into an allow whose reason reaches the agent as `additionalContext` (`AXIOM GATE WARN <code>`); `hard: [codes]` (exact, `prefix.*`, `*`) keeps denying in every mode and cannot be overridden; `override: true` lets the agent pass a non-hard deny by writing `axiom-override: <reason>` in the tool's explanation/goal/description/command; `outside: "deny"|"warn"|"allow"` decides targets beyond the root (`allow` still warns for operating-system directories). Relaxed calls are journaled with `relaxed: "warn"|"override"`, `code` and `override_reason`; `axiom stats` counts them as `relaxed`. A `--post` check in warn mode blocks only on hard codes. Defaults are unchanged (`enforce`, `deny`, no override); `axiom doctor` requires a global bin ≥ 2.7.0 for the new keys.

### Patch Changes

- a1a9be3: `content.noSecrets` (`pii: true`): the e-mail detector no longer reports Google Cloud service-account addresses (`*@*.iam.gserviceaccount.com`, `*-compute@developer.gserviceaccount.com`, `*@appspot.gserviceaccount.com`) as personal data — they are machine identities. Look-alikes such as `x@gserviceaccount.com.evil.ro` are still flagged.
- Updated dependencies [a1a9be3]
  - @codai/axiom-checks@2.7.0
  - @codai/axiom-apply@2.7.0
  - @codai/axiom-axm@2.7.0
  - @codai/axiom-canon@2.7.0
  - @codai/axiom-emitters-web@2.7.0
  - @codai/axiom-plan@2.7.0
  - @codai/axiom-schema@2.7.0

## 2.6.1

### Patch Changes

- 505a92e: `git.cleanTreeFor: ["deploy"]` no longer refuses deploy-class READS (`gcloud run services describe`, `gcloud builds list`, `vercel ls`) on a dirty tree; only mutating deploy commands (the house guard's list) are dirty-gated. Found by the S-1219 cutover dry run.
- @codai/axiom-apply@2.6.1
  - @codai/axiom-axm@2.6.1
  - @codai/axiom-canon@2.6.1
  - @codai/axiom-checks@2.6.1
  - @codai/axiom-emitters-web@2.6.1
  - @codai/axiom-plan@2.6.1
  - @codai/axiom-schema@2.6.1

## 2.6.0

### Minor Changes

- 6aec6c9: `command.deny` rules (S-1208): the gate can refuse shell commands by regex or argv prefix, with `unless`, `fix` and `ask`; `"pack": "house"` enables the ported rules of the PowerShell house guard, pinned by a 93-case parity corpus generated from the real guard. `importGuard` / `importGuardProfile` (S-1216) convert a PowerShell guard's rule tables into command rules, and `scripts/guard-parity.mjs` generates, checks and replays shadow-mode decisions against the guard.
- 6aec6c9: Gate coordination adapter and git-state facts (S-1212, S-1213). `coord.ts` reads a generic file
  protocol of marks (frozen/blocked resource classes), leases (protected worktree slots) and
  queue-required wrappers (`coord.frozen`, `coord.leased`, `coord.queueRequired`), with the agentq
  mapping as `AGENTQ_EXAMPLE`. `gitfacts.ts` reads `HEAD`, refs and the index (DIRC v2/v3/v4)
  straight from `.git` without spawning git, for `git.dirtyTree`, `git.noPathspec` and `git.branch`.
- 6aec6c9: Human-only confirmDigest (S-1206).

  - `axiom_apply` and `axiom_write` carry `_meta["anthropic/requiresUserInteraction"]: true` in `tools/list`, so Claude Code always asks the user before calling them (a `PreToolUse` hook cannot skip that prompt).
  - When the client declares form elicitation, the apply step first asks the human through MCP elicitation: a message with the manifestDigest, root, file count and ≤ 20 `op path` lines, plus a form with `confirm` (boolean) and `digest12` (the first 12 hex characters of the digest, typed by hand). Decline / cancel / wrong digest → `ERR_CONFIRM_DIGEST_MISMATCH` with `details.reason` = `declined` | `cancelled` | `mismatch`. It works on both wire eras: the handler returns the SDK's `input_required` result, which a 2026-07-28 client fulfils and retries (the requestState is HMAC-bound to the digest, 15 min TTL), and which the SDK's legacy shim turns into a real `elicitation/create` on 2025 connections.
  - Clients without elicitation keep the confirmDigest echo, unless the server runs with `requireHuman` (`CreateServerOptions.requireHuman`, `--require-human` on the CLI) → `ERR_CONFIRM_DIGEST_MISMATCH { reason: "elicitation-unsupported" }`.
  - New `auditElicitationHooks(root, home)` (`src/elicit-audit.ts`) for `axiom doctor`: Claude Code `Elicitation` / `ElicitationResult` hooks that could answer the confirmation without a human → `fail elicitation.autoAnswer`; VS Code `chat.tools.global.autoApprove` / `chat.tools.autoApprove` true → `warn elicitation.autoApprove`.
- 6aec6c9: `axiom init --upgrade` upgrades an existing wiring in place (gate profile `record`/`steer`, `axiom-hook` when a daemon runs, npx → global bin MCP entries, legacy exec hook, missing PostToolUse entries). `axiom init --managed --out <dir>` writes Claude Code managed settings, a Codex `requirements.toml`, Cursor and Copilot policy hooks and a VS Code policy note. Claude, Codex and Copilot get a PostToolUse post-write check (`postMain` in `post-write.ts`, `axiom gate --stdin --post`). `axiom doctor` adds `failopen.<harness>` warnings for harnesses whose hook failure path fails open, plus `hook.post.<harness>`. Fresh gate profiles set `record: true`.
- 6aec6c9: SARIF + OpenTelemetry (S-1214, S-1217).

  - `reportToSarif()` (`src/sarif.ts`) maps a `CheckReport` to SARIF 2.1.0 (one rule per finding id, severity → level, POSIX `%SRCROOT%` locations with the bundle as fallback, stable `partialFingerprints["axiom/v1"]`) for `axiom check --format sarif`. The GitHub Action gains `sarif` / `check-profile` inputs and a `sarif-path` output and uploads the log with `github/codeql-action/upload-sarif` (SHA-pinned v4.38.3).
  - Opt-in OTLP/HTTP JSON trace export from the gate daemon (`src/otel.ts`, no new dependency): one `execute_tool <tool>` span per judged hook call with the GenAI semantic-convention attributes (`gen_ai.operation.name`, `gen_ai.tool.name`, `gen_ai.tool.call.id`) plus `axiom.*`; a deny is status UNSET, only `ERR_INTERNAL` is ERROR. Configured from `AXIOM_OTEL_ENDPOINT` / `OTEL_EXPORTER_OTLP_*` / `OTEL_SERVICE_NAME`; `ServeOptions.otel` records and flushes on close.
- 6aec6c9: Session guards and undo (S-1209, S-1215, S-1210): `session-guard.ts` adds cross-session overwrite
  detection (`session.foreignWrite`), the blind whole-file overwrite guard (`blind.overwrite`) and the
  stale-script guard (`blind.staleScript`), configured by `"sessions"` in the gate profile. `undo.ts`
  captures gate-side pre-images into the CAS and restores a session's writes conflict-aware
  (`undoSession`). `axiom gc` keeps undo pre-images younger than `undoTtlMs` (default 7 days) live and
  prunes expired undo logs; `GcResult` gains `undoLive` and `undoPruned`.
- 6aec6c9: `axiom stats` (S-1211): allow/deny/ask counts, deny codes, shadow diffs and gate p50/p95 from
  `.axiom/decisions.jsonl`, broken down per harness, tool and post-tool phase, plus harness-log
  alarms — `gate.silent` (hooks fire for the workspace in VS Code but the axiom gate is not among
  them), `gate.nonBlocking`, `gate.slow` and `decisions.empty`. Reads the VS Code hook log and, new,
  the Copilot CLI `~/.copilot/session-state/*/events.jsonl` hook events (`parseCopilotCliHookRuns`,
  `findCopilotCliEventLogs`); `hooklog` now exports `GATE_SILENT_MIN_RUNS` and `samePathLoose`.

### Patch Changes

- `axiom doctor` / `axiom stats`: a VS Code hook-log cwd that is an alias of the root (macOS `/var` → `/private/var`, Windows 8.3 short names, junctions) now matches the root, so the silent-gate check fires there too (CI was red on macOS/Windows since 2.5.2).
- @codai/axiom-apply@2.6.0
  - @codai/axiom-axm@2.6.0
  - @codai/axiom-canon@2.6.0
  - @codai/axiom-checks@2.6.0
  - @codai/axiom-emitters-web@2.6.0
  - @codai/axiom-plan@2.6.0
  - @codai/axiom-schema@2.6.0

## 2.5.2

### Patch Changes

- **The gate now actually runs in VS Code.** `axiom init` wrote `.github/hooks/axiom-gate.json` with an `exec`/`args` entry — a Copilot-CLI-only form that VS Code silently skips (0 gate runs in ~11k VS Code tool calls on 2026-10-14). The file now uses `command` + `bash` + `powershell` (`axiom.cmd gate --stdin --format auto; exit $LASTEXITCODE`), `timeoutSec: 15`, and serves VS Code, Copilot CLI and the Copilot cloud agent from one file. A pre-2.5.2 exec-only file is migrated by `axiom init` without `--force`.

  - Windsurf/Devin and Codex Windows commands propagate the exit code: PowerShell `-Command` turned the deny exit 2 into 1, so Windsurf never blocked on Windows.
  - Claude Code hook: `onFailure: "block"` (a crashed/timed-out gate refuses the tool), matcher adds `Bash|PowerShell`, `--format claude`, 15 s timeout.
  - `axiom doctor` fails `hook.copilot` on an exec-only file, and fails `hook.log.vscode` when VS Code's hook log shows ≥ 20 PreToolUse runs for the workspace but none of them is the gate.
- @codai/axiom-apply@2.5.2
  - @codai/axiom-axm@2.5.2
  - @codai/axiom-canon@2.5.2
  - @codai/axiom-checks@2.5.2
  - @codai/axiom-emitters-web@2.5.2
  - @codai/axiom-plan@2.5.2
  - @codai/axiom-schema@2.5.2

## 2.5.1

### Patch Changes

- 4009b59: `axiom <verb> --help` (or `-h`) now prints the usage text with exit 0. Before, every verb's strict argument parser rejected it with "Unknown option '--help'" (and `axiom gate --help` reported `AXIOM GATE ERROR`). Dependencies refreshed to the latest stable: zod 4.6.7, vitest 5.0.4.
- 424297a: Hardening from the first CodeQL (security-extended) scan:

  - Linear-time parsing where a regex was polynomial on adversarial input: base64 padding in `blobByteLength` (schema), trailing separators in root containment (mcp), git remote path trimming (apply), and legacy `FAIL name: reason` guard output (checks).
  - No check-then-read window: `repo.read` facts and pre-image hashing read through one file handle, and pre-image / worktree `.git` reads confirm the handle is the same inode `lstat` saw (a swap to a symlink reads as drift, never hashed).
  - `axiom doctor` refuses to probe a daemon whose `~/.axiom/daemon.json` names a non-loopback host, so a tampered state file cannot send the bearer token off the machine (same rule as the hook client).
- `axiom-hook` (native gate client, release assets): a daemon verdict that arrived complete is no longer discarded when Windows ends the connection with a reset instead of EOF (it fell back, or failed closed, on a verdict it already had). New `AXIOM_HOOK_IO_TIMEOUT_MS` (100–30000) overrides the 1.5 s daemon I/O deadline. Transitive dependency advisories cleared with pnpm `overrides` (`pnpm audit` clean).
- Updated dependencies [424297a]
  - @codai/axiom-schema@2.5.1
  - @codai/axiom-checks@2.5.1
  - @codai/axiom-apply@2.5.1
  - @codai/axiom-axm@2.5.1
  - @codai/axiom-emitters-web@2.5.1
  - @codai/axiom-plan@2.5.1
  - @codai/axiom-canon@2.5.1

## 2.5.0

### Minor Changes

- 90def4c: New MCP tool `axiom_write`: a one-tool, two-step transactional write. Call it with `files` (write/delete, utf8/base64, mode) to get a `preview` (manifestDigest, diff, pre-apply checks; nothing outside `.axiom/` touched), then call it again with the same files and `confirmDigest` to apply exactly like `axiom_apply` (journal, two-phase commit, one-step rollback). Pre-images are bound into the digest, so a target changed since the preview fails with `ERR_CONFIRM_DIGEST_MISMATCH`.
- 90def4c: Phase 8 (D-36, D-37): a gate cheap enough for every tool call, in every harness.

  - `axiom serve --hook --root <abs>…` — resident gate daemon on loopback (Origin/Host refusal, optional bearer token, `~/.axiom/daemon.json`). `axiom gate --stdin` (node and SEA) asks it first and falls back to the in-process gate when it gives no verdict; Claude Code can call it as a `type: "http"` hook with `onFailure: "block"` (no process per call, ~4–5 ms).
  - Native thin client `axiom-hook` (Rust, std only) shipped as release assets, in the brew formula and the install scripts; fails closed in the harness's format when neither the daemon nor `axiom` can run.
  - `axiom gate --format auto|claude|copilot|vscode|codex|cursor|windsurf|gemini|junie|cline` and payload support for Cursor, Windsurf/Devin, Codex `apply_patch`, Gemini CLI, Junie and Cline. Cursor `Delete` and Gemini/Cline `replace` tools are now write-class (they were allowed unchecked).
  - `axiom init` / `axiom doctor` cover all nine harnesses; `init --daemon`; doctor checks the daemon, the global bin against gate-profile keys, and VS Code's Copilot hook log for gate runs that ended `NonBlockingError` (advisory denies).
  - Gate profile `steer: off|hint|require` + `steerGlobs` (init writes `hint`) and the new MCP tool `axiom_write` (preview → apply with `confirmDigest`).
  - Gate profile `record: true` → `.axiom/decisions.jsonl`; `axiom attest decisions [--sign]` emits in-toto agent-decision v0.1 Statements (`AGENT_DECISION_V0_1`, `argsHash`, `buildAgentDecisionStatement` in `@codai/axiom-canon`).

  A gate profile that uses `steer`, `steerGlobs` or `record` requires axiom ≥ 2.5.0 wherever the hook runs (older gates reject unknown keys and deny every write).

### Patch Changes

- Updated dependencies [90def4c]
  - @codai/axiom-canon@2.5.0
  - @codai/axiom-apply@2.5.0
  - @codai/axiom-checks@2.5.0
  - @codai/axiom-plan@2.5.0
  - @codai/axiom-axm@2.5.0
  - @codai/axiom-emitters-web@2.5.0
  - @codai/axiom-schema@2.5.0

## 2.4.1

### Patch Changes

- 0a80ca7: `axiom doctor` reads `.vscode/mcp.json`, hook files and `.claude/settings.json` as JSONC (comments, trailing commas) — a commented brivio `mcp.json` was reported as "not valid JSON".
- 3745b9a: `axiom gate --stdin` now actually blocks in VS Code on Windows, stops denying agents that work in sibling worktrees, and answers read-only tools faster (D-35).

  - **A deny exits `0` with the JSON document** (`hookSpecificOutput.permissionDecision: "deny"` + flat `permissionDecision`). Previously it exited `2`; the npm `axiom.ps1` shim rewrote that to `1`, and VS Code treats `1` as a non-blocking warning — 129 of 134 production denies in one week let the tool run. Every JSON-aware harness (VS Code, Claude Code, Copilot CLI, Codex, Gemini CLI, Junie) honours the document on exit `0`. `--deny-exit 2` restores the exit-code deny for harnesses that read only the exit code (Windsurf). Usage errors still exit `2`. `axiom doctor` now detects a denied probe from the JSON as well.
  - **Worktree-aware containment**: a write into another worktree of the same repository (same git common dir, verified through the worktree's `gitdir` back-link — read from disk, no `git` spawn) is judged against that worktree's root and gate profile instead of `ERR_CONTAINMENT`. Worktrees of other repositories and forged `.git` files still deny.
  - **Fast path**: read-only tool calls are answered by a zero-dependency module before the gate chunk loads (Windows p50 207 → 141 ms, ≈ node's own start).
- @codai/axiom-apply@2.4.1
  - @codai/axiom-axm@2.4.1
  - @codai/axiom-canon@2.4.1
  - @codai/axiom-checks@2.4.1
  - @codai/axiom-emitters-web@2.4.1
  - @codai/axiom-plan@2.4.1
  - @codai/axiom-schema@2.4.1

## 2.4.0

### Minor Changes

- 77ebf23: Phase 7 — adoption and the multi-agent promise (D-34, S-701..S-709).

  - **`axiom init` / `axiom doctor`** (mcp): one command writes `.vscode/mcp.json` (merged), the PreToolUse hook for the detected harness (Copilot/VS Code file, Claude settings merge, Codex note), a repo profile extending `default`, the gate profile and the `.gitignore` rules — idempotent (`created|merged|updated|skipped`, `--force`). `doctor` checks the global bin, hook wiring (an `npx` hook is a warning), gate p95 against the 5 s harness timeout, lock/journal/chain health, profiles and `.gitignore`; exit 2 on any failure.
  - **Multi-agent roots** (apply): overlapping in-flight manifests fail early with the new `ERR_CONFLICT` (`details.otherDigest`, `details.paths`) instead of a late rollback; the root lock is a fair FIFO queue; `lockTimeoutMs` / `--lock-timeout`; `lockStatus()` + MCP resource `axiom://lock`; `ApplyResult.error.details` (schema) carries machine-readable context.
  - **PR mode in an isolated worktree** (apply): `.axiom/wt/<hex12>` on a new branch from HEAD; the shared working tree's HEAD, index and files are never touched.
  - **Tamper-evident journal** (apply): `.axiom/journal/chain.jsonl` hash chain, `verifyChain` / `readHistory` / `journalStatus`; CLI `axiom status`, `axiom log`, `axiom verify --journal` (new code `ERR_JOURNAL_CHAIN`); MCP tool `axiom_status` (18 tools).
  - **Keyless signing** (checks, schema, mcp): `axiom sign --keyless [--bound]` via Sigstore (optional lazy `sigstore` dependency) into `bundle.keylessSignatures`; `manifest.requireSigned.keyless { issuer, subjectRegex, offline }` demands "signed by this CI identity"; fail-closed; new code `ERR_KEYLESS_UNAVAILABLE`.
  - **YAML Plans** (plan, mcp): `compile plan.yaml` (single document, core schema, alias cap, `$schema` key stripped) — same manifest digest as the JSON twin.
  - **Backups**: `keepBackups` / `--keep-backups`, pruned by journal sequence instead of mtime.

### Patch Changes

- Updated dependencies [77ebf23]
  - @codai/axiom-schema@2.4.0
  - @codai/axiom-apply@2.4.0
  - @codai/axiom-checks@2.4.0
  - @codai/axiom-plan@2.4.0
  - @codai/axiom-axm@2.4.0
  - @codai/axiom-emitters-web@2.4.0
  - @codai/axiom-canon@2.4.0

## 2.3.1

### Patch Changes

- 7cf3063: Distribution reach (Phase 6, no wire or API change): the standalone `axiom` binary now installs with `brew install dragoscv/tap/axiom` (formula rendered from the release's attested `SHA256SUMS` and updated by `release.yml` on every tag), the `.vsix` is published to Open VSX for Cursor, VSCodium, Windsurf and Gitpod once the namespace token is configured, and `.axm` examples on the docs site are highlighted with the extension's own TextMate grammar.
- @codai/axiom-apply@2.3.1
  - @codai/axiom-axm@2.3.1
  - @codai/axiom-canon@2.3.1
  - @codai/axiom-checks@2.3.1
  - @codai/axiom-emitters-web@2.3.1
  - @codai/axiom-plan@2.3.1
  - @codai/axiom-schema@2.3.1

## 2.3.0

### Patch Changes

- Updated dependencies [3e357c2]
  - @codai/axiom-checks@2.3.0
  - @codai/axiom-apply@2.3.0
  - @codai/axiom-axm@2.3.0
  - @codai/axiom-canon@2.3.0
  - @codai/axiom-emitters-web@2.3.0
  - @codai/axiom-plan@2.3.0
  - @codai/axiom-schema@2.3.0

## 2.2.1

### Patch Changes

- 5b9efcd: Standalone binaries, MCP Registry listing and the docs site (Phase 5, D-27…D-31).

  - **mcp**: new single-executable entry `src/sea.ts` + `tsdown.sea.config.ts`
    (`pnpm build:sea` → one inlined CommonJS bundle) and `scripts/build-sea.mjs`
    (`node --build-sea`, Node ≥ 25.5). `release.yml` builds `axiom-{linux,darwin}-{x64,arm64}`
    and `axiom-win-x64.exe` natively on five runners, attaches them with `SHA256SUMS` and a
    Sigstore build-provenance attestation to the GitHub release, publishes `server.json` to
    the MCP Registry as `io.github.dragoscv/axiom`, and moves the `v2` tag of
    `dragoscv/axiom/action`. The package version is resolved through `src/version.ts`
    (`define`d at build time in the binary; read from `package.json` otherwise).
    `server.json` ships in the npm tarball. No wire or tool change.
  - **checks**: `expr.cedar` treats `ERR_UNKNOWN_BUILTIN_MODULE` (what a Node single
    executable raises for any non-builtin specifier) as "optional dependency not installed" and
    fails closed with `ERR_PROVIDER_FAILED`, instead of rethrowing.
  - Documentation restructured under `docs/{getting-started,concepts,guides,reference,integration,design}`
    and published at <https://dragoscv.github.io/axiom/> (Astro Starlight, `apps/site`), with
    `llms.txt`, `install.sh` and `install.ps1`.
- Updated dependencies [5b9efcd]
  - @codai/axiom-checks@2.2.1
  - @codai/axiom-apply@2.2.1
  - @codai/axiom-axm@2.2.1
  - @codai/axiom-canon@2.2.1
  - @codai/axiom-emitters-web@2.2.1
  - @codai/axiom-plan@2.2.1
  - @codai/axiom-schema@2.2.1

## 2.2.0

### Minor Changes

- 801d29e: Idempotency and error-code hygiene (S-407).

  - **apply**: re-applying an already-applied digest whose files drifted now
    proceeds for `create` artifacts too (committed as an overwrite, foreign bytes
    backed up) instead of failing `ERR_EXISTS`; the re-written paths are reported
    in the new `ApplyResult.drifted`. A commit failure whose rollback *also* fails
    is now `error.code: ERR_ROLLBACK` (original error kept in message/details)
    instead of the original code with a concatenated message.
  - **schema**: new codes `ERR_FACT_DISABLED` (a predicate/provider disabled by
    the profile or a CLI gate — previously overloaded onto `ERR_UNSUPPORTED_OP`)
    and `ERR_TRUST_STATE_CORRUPT` (`.axiom/trust/state.json` unreadable/invalid —
    previously reused `ERR_JOURNAL_CORRUPT`). `ERR_UNSUPPORTED_OP` now means only
    "operation not implemented" (`axiom_repo_snapshot followSymlinks`).
  - **checks**: `guard.external` gating findings carry `ERR_FACT_DISABLED`;
    trust-state read/parse failures carry `ERR_TRUST_STATE_CORRUPT`.
  - **mcp**: `axiom_manifest_verify` / `axiom verify --root` add
    `signatures.code` (`ERR_SIGNATURE_MISSING` when the bundle has no signature,
    `ERR_SIGNATURE_INVALID` otherwise); a non-JSON `state.json` is
    `ERR_TRUST_STATE_CORRUPT`, not a raw `SyntaxError`.
  - Repo guard `check-error-codes` now fails when any enum member is never raised
    in `src` or never asserted in a behavioural test; behavioural tests added for
    `ERR_DIGEST_FORMAT`, `ERR_SIZE_MISMATCH`, `ERR_JOURNAL_CORRUPT` (corrupt
    journal → recovery still works), `ERR_GIT_NOT_FOUND`, `ERR_GIT_FAILED`
    (non-zero exit and timeout), `ERR_SIGNATURE_MISSING`, `ERR_ROLLBACK`.
- 50900d6: New predicate `expr.cedar` (S-411, D-25): Cedar policies over the same facts
  `expr.cel` sees.

  - **checks**: `expr.cedar { policies, mode?: "forbid" | "permit", message?,
    severity? }` runs one Cedar `isAuthorized` request per artifact — principal
    `Axiom::Plan::"<name>"`, action `Axiom::Action::"<op>"`, resource
    `Axiom::Artifact::"<path>"` (attrs `path`, `op`, `mode`, `ext`, `dir`, and
    when present `sha256`, `bytes`, `origin`, `text`, `exists`), parent
    `Axiom::Manifest::"<digest>"`, context `{ manifest, repo? }`. `mode: forbid`
    (default) appends a permit-all so every `deny` is a per-path finding;
    `mode: permit` is default-deny. Evaluated by `@cedar-policy/cedar-wasm`
    4.13 declared as an **optional** dependency and imported lazily; a host
    without it reports `ERR_PROVIDER_FAILED` (verdict `error`), never `pass`.
    Any Cedar evaluation error (missing attribute, type error, overflow) is a
    provider error — Cedar's "erroring policy does not apply" rule is not
    inherited. Templates, > 256 policies and parse errors →
    `ERR_PREDICATE_PARAMS`; 2 s wall-clock budget per manifest. 156-case
    hand-authored vector suite (`cedar-vectors.json`) + purity test.
  - **axm-lsp**: `expr.cedar` completion/hover; 17 built-ins in parity.
  - **mcp**: declares the same optional dependency so `npm i @codai/axiom-mcp`
    brings the WASM by default (`--no-optional` opts out; `expr.cedar` then
    fails closed).
  - Docs: `docs/checks.md` §expr.cedar including the OWASP Agent Control
    Standard mapping (AXIOM = Guardian on the write channel; `allow`/`deny`
    only) and why OPA/Rego was not chosen.
- 5382984: Gate v2 (S-404, D-18) — `axiom gate --stdin`:

  - **Fail-closed by default.** Malformed payload, empty/oversized/timed-out stdin,
    unreadable profile or any internal error now **deny** (`ERR_INTERNAL`, exit 2)
    with a reason. `--fail-open` restores the 2.1 behaviour; `--strict` is
    accepted and ignored.
  - **Unknown write → deny.** A write-class tool whose target cannot be determined
    (no recognised path key / V4A body) is denied `ERR_UNSUPPORTED_OP` instead of
    silently allowed.
  - **Shell scan.** `Bash`, `run_in_terminal`, `execute_command`, PowerShell and
    friends are scanned for write primitives (`>`, `>>`, `tee`, `rm`, `mv`, `cp`,
    `sed -i`, `dd of=`, `git checkout|restore|reset|rm|mv|stash|clean`,
    `Set-Content`/`Remove-Item`/…); their operands go through the same
    containment + profile checks. Documented heuristic; `--no-shell-scan` opts out.
  - **Root discovery.** The payload `cwd` is walked up to the nearest `.git` or
    repository `.axiom/` (never the home directory), so a sub-directory cwd still
    sees `.git/**` and `.env` in the profile and loads the repo's gate profile.
    Relative targets stay relative to `cwd`. `--no-root-discovery` opts out.
  - **One deny document** on stdout: Claude `hookSpecificOutput`, Copilot flat
    `permissionDecision`/`permissionDecisionReason`, and `axiom.verdict` in the
    OWASP Agent Control Standard v0.1 vocabulary (`allow|deny|modify|ask|defer`)
    plus `code`, `path`, `toolClass`.
  - `GateResult` gains `verdict`, `toolClass`, `root`; `extractTargets` now returns
    `{ cls, targets, undetermined }`.
  - Measured e2e p50 89 ms / p95 104 ms (15 spawns, Windows, Node 26); gate chunk
    283 KB, still SDK-free.
- 6928def: MCP SDK v2 and the 2026-07-28 protocol revision (S-405, D-19):

  - **SDK v2.** `@modelcontextprotocol/sdk` 1.30 → `@modelcontextprotocol/server` 2.0.0, reached
    through one seam, `src/adapter.ts` (new guard `check-sdk-adapter`: no other runtime module may
    import the SDK; tests may import `@modelcontextprotocol/client`).
  - **Two eras, one entry.** stdio is served by `serveStdio(factory)`, HTTP by `createMcpHandler`
    for 2026-07-28 requests plus the sessionful transport for 2025-era clients routed by
    `isLegacyRequest`. `axiom mcp --wire 2026|2025|2026-only` (default `2026` = both eras;
    `2026-only` refuses `initialize` openings). Clients on SDK v1 keep working unchanged.
  - **Cache hints (SEP-2549).** 2026-era `tools/list` / `resources/templates/list` /
    `server/discover` carry `ttlMs: 300000, cacheScope: "public"`; `resources/read` 24 h public
    (content-addressed); `resources/list` 10 s private. Capabilities now advertise
    `listChanged: false` (the catalogue is static).
  - **Bundle.** The SDK moved into the `mcp-lazy` / `http-lazy` chunks: eager `cli.js + cli-main.js`
    dropped from 947 KB to 453 KB (limit 950 KB); `compile`/`verify`/`gate`/`apply` never load it.
  - **Behaviour change.** An unknown tool is answered with JSON-RPC `-32602` (spec) instead of an
    `isError` result — the two conformance scenarios that passed vacuously on that
    (`tools-call-simple-text`, `tools-call-error`) moved to `baseline.yml`.
- c36c818: `content.noSecrets`: PII patterns become opt-in and every pattern gets
  corpus-derived precision (S-414).

  Replaying the recent commits of 30 OSS repositories through the `default`
  profile (the codai SWE-harness write gate) rejected real, harmless edits: 110 of
  3240 files matched `email` (maintainer addresses in `pyproject.toml`,
  `git@github.com`, `user@example.com`) and 107 matched `credentialAssignment`
  (`token: str`, `token = var.set(...)`, `token: write`).

  - **checks**: new param `pii: boolean` (default `false`). `cnp`, `email`,
    `phoneRo`, `card` run only with `pii: true`; `credentialAssignment`, `awsKey`,
    `githubToken`, `privateKey`, `jwt`, `slackToken` always run.
    `credentialAssignment` now requires a quoted literal ≥ 8 chars and skips
    placeholders/interpolations/identifier-shaped values (9/3240 corpus files
    left, all real quoted credentials in tests/READMEs); `email` skips RFC
    2606/6761 domains, `*@github.com`, `git@`/`noreply@` and asset
    pseudo-addresses; `cnp` validates month/day/county and the mod-11 control
    digit. `SECRET_PATTERNS[i].kind` (`"secret" | "pii"`) and
    `PII_PATTERN_NAMES` exported.
  - **mcp**: gate profile gains `pii: boolean` (default `false`), forwarded to
    `content.noSecrets`.

  **Behaviour change**: a profile that relied on `params: {}` catching e-mails,
  CNPs, Romanian phone numbers or card numbers must set `pii: true` (brivio and
  metu profiles updated alongside this release).
- b51eb33: `patch` artifact source (S-401, D-17): `{ type: "patch", format: "unified" |
  "v4a" | "search-replace", preImage: "sha256:…" | "absent", body }`. Compile
  reads the file under the root, requires it to hash to `preImage`
  (`ERR_PATCH_PREIMAGE`), applies the diff with **exact** matching only
  (`ERR_PATCH_NO_MATCH`; malformed body → `ERR_PATCH_FORMAT`) and
  content-addresses the result, so Manifest, checks and apply never see a patch.
  A patch plan and its inline twin share `planDigest` (golden fixtures
  `plan-patch` / `plan-patch-inline`); `origin: "patch"` is recorded on the
  artifact. Three parsers (unified diff, OpenAI/Codex V4A `apply_patch` text for
  one file incl. `@@ context` anchors and `*** End of File`, Aider
  SEARCH/REPLACE) feed one applier. `.axm` gains
  `patch <format> ("sha256:…"|absent) <<HEREDOC`; the LSP completes and documents
  it. `CompileOptions.readPreImage` lets callers (gate, tests) supply pre-images
  without a filesystem root.
- c8de39b: Pre-image binding (S-402). `ManifestBody.preImage[]` records, for every
  artifact path, the sha256 (or `absent`) compile saw under the root — inside the
  canonical body, so the same Plan compiled against two trees yields two
  `manifestDigest`s while `planDigest` is unchanged. `runChecks` verifies it when
  given a root and reports `CheckReport.preImage: verified | drifted |
  unverified` (drift = `error` finding `manifest.preImage` with
  `ERR_PREIMAGE_CHANGED`, verdict `error`). `apply` refuses a first apply on a
  drifted tree with `ERR_PREIMAGE_CHANGED` (`details.phase: "prepare"`) before
  staging anything; re-applies of an already-applied digest are exempt.

  **Manifest format change**: manifests compiled with a root now carry
  `preImage`; the golden `plan-patch` digest is re-pinned. Manifests compiled
  without a root (no `preImage`) are unchanged (`plan-basic` digest identical).
- 38ff1c0: Signing hardening (S-409):

  - **Root-bound signatures.** New DSSE `payloadType`
    `application/vnd.axiom.manifest-bound+json` signs `JCS({ manifest, rootId })`.
    `TrustStore.rootId` (optional) makes a store accept only envelopes bound to
    that id — unbound or otherwise-bound envelopes fail with the new
    `signature.unbound` finding (`UNBOUND` / `ROOT_MISMATCH`). Stores without
    `rootId` accept both forms (unchanged behaviour). `axiom sign --root-id <id>`,
    `axiom trust root-id [<id> | --clear] --root .`; `signEnvelopeBound()` /
    `AXIOM_MANIFEST_BOUND_PAYLOAD_TYPE` in canon, `RootIdSchema` in schema.
  - **Authenticated anti-rollback state.** `advanceTrustState` creates
    `.axiom/trust/state.key` (32 random bytes, 0600) and writes
    `state.json.mac = HMAC-SHA256(key, JCS(state))`. With a key on disk, a
    `state.json` whose MAC is missing or wrong is `ERR_TRUST_STATE_CORRUPT`
    (predicate → `verdict: error`; CLI/MCP → thrown), so `lastCounter` can no
    longer be lowered by editing the file. Roots without a key stay
    unauthenticated until their next apply. `trustStateMac()` /
    `trustStateMacOk()` / `TRUST_STATE_KEY_FILE` exported from checks.
  - `docs/signing.md`: root binding, authenticated state, and a CI key ceremony
    (`AXIOM_SIGNING_KEY` from a GitHub secret in a protected environment; the key
    never lives on a developer machine).
  - `ManifestBundle.schema.json` regenerated.
- 28a39a0: Long-running checks as tasks and chunked plan sessions (S-406, D-24):

  - **Tasks (mcp).** `axiom_check_start` runs the same evaluation as `axiom_check` but returns
    immediately as `{ taskId, status: "working", pollIntervalMs, ttlMs }`; `axiom_task_get` polls
    (attaching the `CheckReport` as `result` once `completed`, or `error` once `failed`/`cancelled`);
    `axiom_task_cancel` aborts a working task and kills every running guard process tree. Tasks are
    tool-level (SDK v2 has no `io.modelcontextprotocol/tasks` runtime), live in the server process,
    are shared by every connection/request a `serverFactory` serves, stay pollable 10 min after
    finishing, and are all aborted when the server stops. At most 8 run concurrently (`ERR_EBUSY`).
  - **Chunked plans (mcp).** `axiom_plan_begin` (header) → `axiom_plan_add` × n (artifact chunks,
    each call ≤ 4 MiB, unique paths across chunks) → `axiom_plan_seal` compiles the assembled Plan
    through the same code path as `axiom_plan_compile`; a fast-check property asserts the sealed
    `manifestDigest`, canonical manifest and blobs equal a one-shot compile for arbitrary plans and
    chunkings. Sessions: 2000 artifacts / 64 MiB, 30 min idle, 16 open per process.
  - **Guards (checks).** `guard.external.timeoutMs` cap raised 60 s → **15 min**;
    `RunChecksOptions.signal` / `GuardFacts.signal` abort the guard pool — a killed guard reports a
    provider finding `ERR_TASK_CANCELLED`.
  - **Error codes (schema).** New closed codes `ERR_TASK_NOT_FOUND`, `ERR_TASK_CANCELLED`,
    `ERR_PLAN_SESSION_STATE`.
  - 11 → 17 tools; `spec/tools.json`, `spec/codai-tools.json`, README and `docs/mcp_api.md` updated.
- ae3d6a6: `axiom verify <bundle> --tree <root> [--pre] [--attest <out>]` (S-403, D-20/D-21):
  compare a real tree with a manifest — every artifact present with its digest
  (deletes absent), or with `--pre` the manifest's declared `preImage` set.
  Exit 1 lists `mismatches[]`; nothing under `.axiom/` is touched. `--attest`
  writes a JCS-canonical in-toto Statement with `predicateType
  https://axiom.dev/attestation/apply/v1` (subjects = manifest + each present
  path) and the bare predicate for `actions/attest`. New `verifyTree()` in
  `@codai/axiom-apply` and `buildApplyAttestation()` in `@codai/axiom-canon`.
  Composite GitHub Action `dragoscv/axiom/action` (inputs `bundle`, `root`,
  `pre`, `attest`, `attestation-path`, `version`; outputs `ok`,
  `manifest-digest`, `mismatches`, `attestation-path`) fails a PR whose tree
  drifted and can upload the attestation; dogfooded by the `verify-action` CI job.
  Docs: `docs/verify-tree.md`.

### Patch Changes

- 02527d8: Doc/code drift sweep (S-410): the `template` source is no longer described as
  "reserved for v2.1 / compile rejects" in the Plan JSON schema, the `.axm` LSP
  hover and the docs — it has been rendered by registered emitters since 2.1.0.
  `VerifyResult.signed` documents that structural verification never verifies
  signatures (use `axiom verify --root` or the `signature.*` predicates). v1-era
  docs (`ir_spec`, `plugin_api`, `reverse_ir_spec`, `MCP-ONLY-PUBLIC-SURFACE`)
  moved to `docs/archive/v1/`. New repo guard `check-stale-markers` fails on any
  forward-looking "planned for vX.Y" note whose version is already released.
- Updated dependencies [801d29e]
- Updated dependencies [50900d6]
- Updated dependencies [c36c818]
- Updated dependencies [b51eb33]
- Updated dependencies [7cb7db7]
- Updated dependencies [c8de39b]
- Updated dependencies [38ff1c0]
- Updated dependencies [02527d8]
- Updated dependencies [28a39a0]
- Updated dependencies [ae3d6a6]
  - @codai/axiom-schema@2.2.0
  - @codai/axiom-apply@2.2.0
  - @codai/axiom-checks@2.2.0
  - @codai/axiom-plan@2.2.0
  - @codai/axiom-axm@2.2.0
  - @codai/axiom-canon@2.2.0
  - @codai/axiom-emitters-web@2.2.0

## 2.1.0

### Minor Changes

- a483fe8: DSSE signing, key pinning and anti-rollback (PLAN.md S-302 / D-16) — see `docs/signing.md`.

  - **canon**: `signEnvelope(body, privateKey)`, `verifyEnvelope(env, trustedKeys)` →
    `{ ok, keyids, payload?, reason? }` with closed reasons `BAD_PAYLOAD_TYPE | NO_SIGNATURES |
    BAD_PAYLOAD | NOT_CANONICAL | UNKNOWN_KEY | BAD_SIGNATURE`; `keyidFor` (= hex sha256 of the raw
    32-byte public key), `generateKeyPair`, `privateKeyFrom` (base64 PKCS#8, raw seed or PEM),
    `publicKeyFrom`. Ed25519 via `node:crypto`, no dependency. Envelope payloadType
    `application/vnd.axiom.manifest+json`, payload `base64(JCS(body))`, DSSE PAE.
  - **schema**: `ManifestBundle.signatures?: ManifestSignature[]` (outside the canonical body —
    `manifestDigest` unchanged), `ManifestBody.counter?` and `Plan.counter?` (int ≥ 0, inside the
    hash), `TrustedKey`/`TrustStore` (`.axiom/trust/keys.json`) and `TrustState`
    (`.axiom/trust/state.json`) schemas. New closed error codes `ERR_SIGNATURE_MISSING`,
    `ERR_SIGNATURE_INVALID`, `ERR_ROLLBACK`. JSON schemas regenerated.
  - **plan**: `Plan.counter` is copied verbatim into `ManifestBody.counter`.
  - **checks**: `manifest.requireSigned` now verifies:
    `{ minSignatures?: 1, antiRollback?: false, trustFile?: ".axiom/trust/keys.json" }`. Findings
    `signature.missing | unknownKey | bad | notCanonical | rollback`; trust file missing/unreadable
    or no root → `verdict: error` (fail closed). Registry stays at 16 ids (the v2.0 presence-only
    stub is replaced).
  - **mcp**: CLI verbs `axiom keygen [--out <dir>] [--name]` (private key → file mode 0600, public
    entry → stdout), `axiom sign <bundle> [--key-file|$AXIOM_SIGNING_KEY] [-o]`,
    `axiom verify <bundle> --root <dir>` (also checks signatures), `axiom trust add|remove|list
    --root`. `axiom_manifest_verify` accepts `root` and reports `signatures: { trustFile, keyids,
    findings, ok }`. `axiom apply` / `axiom_apply` advance `lastCounter` only when the effective
    checks include `manifest.requireSigned { antiRollback: true }` and the result is `applied`.
  - Documented non-goal: cross-root replay is **not** prevented (root is deliberately not bound
    into the payload).
- f70b6d2: Template sources (S-207, D-13). `compilePlan(plan, { emitters })` now renders
  `{ type: "template", emitter, template, params }` sources through an injected
  `EmitterRegistry` (`createEmitterRegistry`, `TemplateEmitter`, `TemplateDef` exported from
  `@codai/axiom-plan`; `plan` gains no dependency). Rendered bytes follow the inline path; the
  manifest records `origin: "template"` and `toolchain.emitters[<id>] = <version>` so an emitter
  bump changes `manifestDigest`, while `params` are hashed into `planDigest`. New closed error codes
  `ERR_EMITTER_UNKNOWN`, `ERR_TEMPLATE_UNKNOWN`, `ERR_TEMPLATE_PARAMS` (template sources no longer
  raise `ERR_UNSUPPORTED_OP`).

  New package `@codai/axiom-emitters-web`: emitter `web@2.0.0` with seven small deterministic
  golden-stack templates — `next.route-handler`, `next.server-action`, `hono.route`,
  `drizzle.table`, `biome.config`, `tailwind.globals`, `readme.section` — each with strict Zod
  params, a committed golden file and a pinned cross-OS manifest digest. Not an app generator.

  `@codai/axiom-mcp` registers `web` in `axiom_plan_compile` / `axiom_plan_validate` and
  `axiom compile`, adds the `axiom emitters [--json]` verb and the static `axiom://emitters`
  resource. No tool input schema changed.
- d9bcbbe: Streamable HTTP transport: `axiom mcp --http <host:port> [--http-token-env NAME]` serves MCP at
  `POST/GET/DELETE /mcp` (+ unauthenticated `GET /health`) on plain `node:http` — one session per
  `Mcp-Session-Id`, 30-min idle eviction, 4 MiB body limit, DNS-rebinding protection on loopback,
  mandatory constant-time bearer token on any non-loopback bind (refuses to start without one).
  Loaded lazily from `dist/http-lazy.js`; stdio stays the default and the eager bundle is unchanged.
  A new private `packages/conformance` harness runs `@modelcontextprotocol/conformance` against it in
  CI with an expected-failures baseline (0 unexpected failures).
- 40d88ee: `axiom migrate v1 <manifest.json> [-o plan.json] [--profile <name>] [--cas <root>] [--content <dir>] [--overwrite]` — lift an AXIOM 1.0.x manifest into a v2 `Plan` (S-305). Paths become POSIX `RelPath`s, `contentUtf8`/`contentBase64` become `inline` sources, hash-only artifacts are read from the v1 output tree and re-verified against their `sha256` (or stored in `<root>/.axiom/cas` with `--cas`), known policy evidence and the built-in `budget`/`edge` profile constraints map to `content.noSecrets`/`deps.max`/`manifest.maxTotalBytes`/`content.maxBytes`, and every field without a v2 equivalent (`buildId`, `irHash`, `createdAt`, per-artifact `sha256`/`bytes`/`kind`, runtime evidence) is listed in `metadata.migration.dropped` with a reason — no timestamps enter the Plan. Exit 0 clean, 1 migrated with warnings (still written), 2 not a v1 manifest (`ERR_INVALID_MANIFEST`). `migrateV1()` is exported for programmatic use; the code ships as a lazy chunk (`dist/migrate-lazy.js`) so the eager CLI bundle is unchanged. See `docs/migrate.md`.
- 40d88ee: `ref` sources are resolved (PLAN.md S-303). `resolveRef(source, { root, allowNet, allowlist?,
  allowFile?, maxBytes?, timeoutMs?, fetchImpl? })` returns the bytes from `<root>/.axiom/cas` when
  the pinned digest is already there — no network, no policy — and otherwise fails closed with
  `ERR_NET_DISABLED` unless `allowNet`. With it: `https:` only (`file:` behind `allowFile`), no
  credentials in the URI, optional host allowlist with `*.example.com` wildcards
  (`ERR_NET_DENIED`), `redirect: "error"`, AbortController timeout, streamed download with a running
  sha256 and a hard byte cap (`ERR_BLOB_TOO_LARGE`), digest mismatch → `ERR_DIGEST_MISMATCH` and
  nothing stored, match → fsync + atomic rename into the CAS. Error details carry the URI redacted
  to origin + path. `compilePlan` gains `net?: RefNetOptions` (default offline); the manifest keeps
  `origin: "ref"` and ref bytes are never inlined into `blobs`. `apply` is unchanged: CAS or
  `ERR_REF_OFFLINE`.

  CLI: `axiom compile … --allow-net [--net-allow host[,host]] [--allow-file]`, and a new
  `axiom gc --root <dir> [--dry-run] [--older-than <n>(ms|s|m|h|d)] [--keep all-manifests|journal]`
  that removes CAS blobs no stored manifest references (plus stale `*.tmp`), under `.axiom/lock`
  (live holder → `ERR_LOCKED`), idempotent, reporting
  `{ scanned, live, missing, removed: [{sha, bytes}], skippedYoung, freedBytes }`. Neither is an MCP
  tool by design. New closed codes: `ERR_NET_DISABLED`, `ERR_NET_DENIED`, `ERR_NET_FAILED`. Docs:
  `docs/cas.md`, `docs/plan-format.md` § Ref sources.
- 40d88ee: `axiom_repo_snapshot` — deterministic, content-addressed inventory of a root (PLAN.md S-304) —
  see `docs/snapshot.md`. Successor of the v1 `reverse-ir`.

  - **schema**: `RepoSnapshotSchema` (`{ apiVersion, kind: "RepoSnapshot", root: { kind: "relative" },
    snapshotDigest, body: { files: [{ path, bytes, sha256?, mode, kind: "file"|"symlink" }],
    truncated, counts: { files, bytes } } }`), `RepoSnapshotBodySchema`, `RepoSnapshotEntrySchema`.
    `schemas/RepoSnapshot.schema.json` emitted.
  - **mcp**: READ tool `axiom_repo_snapshot { root?, include?, exclude?, maxFiles? (20000, cap 50000),
    maxBytes? (64 MiB), respectGitignore?, withContentDigest? }` → `RepoSnapshot` with
    `snapshotDigest = sha256(JCS(body))`; no timestamps or absolute paths, files sorted by
    `compareUtf8`, `.git/` and `.axiom/` always skipped, root `.gitignore` honoured, symlinks recorded
    but never followed (target hashed only when inside the root), globs containing `..` →
    `ERR_CONTAINMENT`. Truncated results are a deterministic sorted prefix. CLI verbs
    `axiom snapshot --root <dir> [-o] [--include] [--exclude] [--max-files] [--max-bytes] [--no-gitignore]
    [--no-digest]` and `axiom snapshot-diff <a.json> <b.json>` (pure `diffSnapshots` →
    `{ added, removed, changed }`). `axiom schema RepoSnapshot` and `axiom://schema/RepoSnapshot`.
    The server now exposes 11 tools.

### Patch Changes

- Updated dependencies [5d1d33f]
- Updated dependencies [a483fe8]
- Updated dependencies [f70b6d2]
- Updated dependencies [40d88ee]
- Updated dependencies [40d88ee]
  - @codai/axiom-checks@2.1.0
  - @codai/axiom-canon@2.1.0
  - @codai/axiom-schema@2.1.0
  - @codai/axiom-plan@2.1.0
  - @codai/axiom-emitters-web@2.1.0
  - @codai/axiom-apply@2.1.0
  - @codai/axiom-axm@2.1.0

## 2.0.0

### Major Changes

- 23d80d5: New `@codai/axiom-mcp` 2.0.0: stdio MCP server (`McpServer.registerTool` with annotations, Zod v4 input/output
  schemas, `structuredContent`), 9 tools (`axiom_plan_validate|plan_compile|manifest_verify|check|apply_dry_run|apply|rollback|manifest_diff|roots_list`),
  5 resource templates (`axiom://manifest|report|applied|profile|schema`), frozen `--root` allowlist with no
  env/cwd fallback, stderr-only JSON-lines logging, 4 MiB payload guard, `spec/tools.json` generated from the
  registry, and an `axiom` CLI (`compile|verify|check|apply|rollback|diff|schema|mcp`) bundled into a single
  self-contained `dist/cli.js`.

### Minor Changes

- f2e60b0: Git PR mode (S-201, design §4.3). `apply({ mode: "pr", branch?, commitMessage? })`
  creates a branch (default `axiom/<name>/<digest12>`, deterministic), runs the
  ordinary two-phase fs apply, stages exactly the touched paths with
  `git add -- <paths>` and commits with the message on stdin (`-F -`). Every git
  call is `spawn("git", args, { shell: false })` with a scrubbed env
  (`GIT_DIR`/`GIT_WORK_TREE` dropped, `GIT_TERMINAL_PROMPT=0`); branch names are
  checked by regex and `git check-ref-format --branch`. Result carries
  `git: { branch, commit, compareUrl? }` (GitHub/GitLab compare URL from `origin`).
  No push, no PR creation, hooks honoured. New closed error codes:
  `ERR_GIT_NOT_FOUND`, `ERR_GIT_NOT_REPO`, `ERR_GIT_DIRTY`, `ERR_GIT_BRANCH_EXISTS`,
  `ERR_GIT_BRANCH_INVALID`, `ERR_GIT_FAILED`. MCP `axiom_apply` accepts
  `mode: "fs" | "pr"`, `branch`, `commitMessage`.
- c629d26: New `@codai/axiom-axm`: the `.axm` v2 front-end (S-204). Chevrotain 13 lexer + CST parser implementing the
  §6 EBNF (`axiom "2"`, `plan Ident { intent | profile | capabilities [..] | artifact String {..} | check Ident using
  QualIdent [Json] | meta Json }`, sources `inline <<HEREDOC | template | cas | ref`) compiled 1:1 into a
  `PlanSchema`-validated `Plan`. `parseAxm(source)` never throws and returns `{ plan?, diagnostics[] }` with
  1-based `{line, column}` ranges and closed `ERR_*` codes (lexer, parser with expected-token messages, semantic:
  duplicate artifact path / unknown capability / Zod issues mapped back to source). `formatAxm(plan)` is the
  deterministic inverse (`parseAxm(formatAxm(p)).plan` deep-equals `p`, property-tested). CRLF input is normalised
  to LF; heredoc terminators must be alone on their line.

  `@codai/axiom-mcp`: new read-only tool `axiom_axm_parse { source } → { plan?, diagnostics[] }` and
  `axiom compile <plan.axm>` (parses first; on errors prints diagnostics JSON and exits 2). The parser is a
  lazily imported chunk, so `cli.js + cli-main.js` stay inside the 950 KB budget and cold start is unchanged.
- 04ec4ab: Emit `spec/codai-tools.json` — the 9 MCP tools in the entry shape of codai's
  `packages/agent-core/spec/tools-v2.json` (`{ name, risk, description, parameters }`) so codai agents can
  gate them under `APPROVAL_MATRIX`; generated by `build:spec` alongside `spec/tools.json` and pinned by the
  parity test. `axiom_plan_compile` is now annotated `readOnlyHint: false` (risk `ACT`): with `store: cas` or
  a `root` it writes under `<root>/.axiom/`. See `docs/integration/codai.md`.
- f2e60b0: New `axiom gate --stdin [--root <dir>] [--profile <file>] [--strict] [--log-level …]` — PreToolUse hook
  mode (S-203, v2-architecture §5.6). Reads one Claude Code (`tool_name`/`tool_input`/`cwd`) or Copilot CLI
  (`toolName`/`toolArgs` JSON string/`cwd`) payload, extracts the write target(s) of
  `Write|Edit|MultiEdit|NotebookEdit|create_file|replace_string_in_file|insert_edit_into_file|apply_patch|multi_replace_string_in_file|edit_notebook_file|write|edit`
  and runs only the fast rules: realpath containment + `RelPath` validation (`..`, `CON`, NTFS ADS →
  `ERR_CONTAINMENT`/`ERR_PATH_*`), `path.deny`, `path.allow`, `content.noSecrets` and `content.maxBytes`
  (real `@codai/axiom-checks` predicates over a synthetic single-artifact context) from
  `--profile` → `<root>/.axiom/gate-profile.json` → `~/.axiom/gate-profile.json` → built-in default.
  Allow = exit 0, silent. Deny = exit 2, `AXIOM GATE DENY <code>: <reason> (<relpath>)` on stderr and the
  Claude `hookSpecificOutput` deny JSON on stdout. Malformed payload / 2 s stdin timeout / internal error
  fail **open** (exit 0 + warn) unless `--strict`. Ships as its own lazy chunk (`dist/gate-lazy.js`, no MCP
  SDK) reached directly from `cli.js`; in-process p95 ≈ 5 ms, end-to-end ≈ 150–200 ms. New guard
  `check-gate-latency` (p95 ≤ 250 ms). Wiring for Copilot CLI, VS Code and Claude Code in `docs/hooks.md`.
- fc679b9: `guard.external` is now a real predicate (S-202, v2-architecture §3.2). It spawns a repository-owned
  guard — a relative `command` that must realpath inside `<root>/scripts/` (`.mjs/.js/.cjs` via the
  current `node`, `.ps1` via `pwsh -NoProfile -ExecutionPolicy Bypass -File`) or an absolute executable
  that exactly matches an entry of the new `guardAllowlist` — with an args array (never a shell),
  `windowsHide`, a scrubbed whitelist environment plus `params.env`, `AXIOM_MANIFEST_DIGEST` and
  `AXIOM_ROOT`, the JCS bundle/manifest on stdin, and a wall-clock timeout that kills the process tree
  (`ERR_GUARD_TIMEOUT`). stdout must be a `GuardOutput` JSON object `{ ok, findings? }`; non-JSON stdout
  on any exit code fails closed with `ERR_GUARD_OUTPUT` (stderr tail 4 KiB in facts). brivio-style
  `OK`/`FAIL` text is accepted only with `legacyText: true`. Guards run only when the profile sets
  `facts.allowGuards` **and** `runChecks` receives `allowGuards: true`; otherwise a single `error`
  finding ("external guards disabled"). `runChecks` executes guard checks in a pool of
  `min(4, os.cpus().length)` and reports the `guard` provider as `ok|skipped|error`.

  `@codai/axiom-mcp`: `axiom mcp|check|apply` accept `--allow-guards` and repeatable
  `--guard-allowlist <abs>`, threaded into every `runChecks` call (`createServer(policy, { guards })`).
  Docs: `docs/checks.md` (contract table), `docs/integration/brivio.md` (adapter for `run-guards.mjs`).

### Patch Changes

- Updated dependencies [f258a6e]
- Updated dependencies [f2e60b0]
- Updated dependencies [c629d26]
- Updated dependencies [fc679b9]
  - @codai/axiom-apply@2.0.0
  - @codai/axiom-schema@2.0.0
  - @codai/axiom-axm@2.0.0
  - @codai/axiom-checks@2.0.0
  - @codai/axiom-plan@2.0.0
  - @codai/axiom-canon@2.0.0
