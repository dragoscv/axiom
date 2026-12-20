# @codai/axiom-apply

## 4.0.0

### Patch Changes

- @codai/axiom-canon@4.0.0
  - @codai/axiom-schema@4.0.0

## 3.0.0

### Major Changes

- 9122967: Security hardening from the 2026-10-19 reality check (D-41, S-1301..S-1308, S-1313):
  
  - **Gate.** One shell lexer (`shell-lex.ts`) splits on newlines, strips quotes and PowerShell backticks, folds git global options and decodes `-EncodedCommand`. Force push, reset --hard, clean -f and worktree remove --force are detected semantically (`-uf`, `+refspec`, `--mirror`, `git -C . push -f`, ...). New `house.pushDelete`, `house.stashDrop`, `house.undecodable`. Every command rule is evaluated: a hard code wins regardless of order. Whole-tree `git clean` / `reset --hard` is `git.destructiveTree` (hard when reset/clean are) and is judged before containment. Globs are case-insensitive on Windows/macOS, 8.3 short names are refused, `\\?\` system paths are recognised.
  - **Overrides.** `axiom-override: <reason>` is read only from explanation/goal/description/reason or a trailing shell comment outside quotes and heredocs; never from file content or an apply_patch body; the reason needs ≥ 3 words and ≥ 12 letters. Every relaxed decision is journaled.
  - **Profiles.** Unknown keys warn instead of denying; `version` newer than the binary → `ERR_PROFILE_VERSION`; broken profiles → `ERR_INVALID_PROFILE`; profile errors are never covered by `--fail-open`. A linked worktree inherits the main clone's profile when its own is missing or older. `axiom init` writes enforce + the house pack + four hard codes.
  - **Daemon protocol 2.** Mandatory per-start key, HMAC-signed responses, nonce, no bearer, argv allowlist, payload roots checked after normalisation, bounded body; protocol-1 clients get 426 and spawn.
  - **Apply.** `.axiom/` is reserved under any case / NFC / 8.3 / junction alias (`ERR_PATH_RESERVED_DIR`); journal backup paths are contained (`ERR_JOURNAL_CORRUPT`); rollback is a no-op on an already rolled-back digest, refuses drift (`ERR_PREIMAGE_CHANGED`, `force`) and missing backups (`ERR_ROLLBACK`); dry-run writes nothing.
  - **Plan / checks.** A `ref` CAS hit is re-hashed (`casGetUnverified` is the raw reader); pre-image and repo-fact reads no longer follow junctions out of the root.
  - **Misc.** Empty stdin allows with a warning (oversize stays fail-closed); JSON parse errors never echo the payload; `noSecretsExclude` for PII-class findings; `create_and_run_task` is scanned; rename/move/mkdir tools are writes; Claude denies emit only `hookSpecificOutput`; Junie gets `ask`; new `kiro` format.

### Patch Changes

- Updated dependencies [9122967]
- Updated dependencies [9122967]
  - @codai/axiom-schema@3.0.0
  - @codai/axiom-canon@3.0.0

## 2.7.0

### Patch Changes

- @codai/axiom-canon@2.7.0
  - @codai/axiom-schema@2.7.0

## 2.6.1

### Patch Changes

- @codai/axiom-canon@2.6.1
  - @codai/axiom-schema@2.6.1

## 2.6.0

### Patch Changes

- @codai/axiom-canon@2.6.0
  - @codai/axiom-schema@2.6.0

## 2.5.2

### Patch Changes

- @codai/axiom-canon@2.5.2
  - @codai/axiom-schema@2.5.2

## 2.5.1

### Patch Changes

- 424297a: Hardening from the first CodeQL (security-extended) scan:
  
  - Linear-time parsing where a regex was polynomial on adversarial input: base64 padding in `blobByteLength` (schema), trailing separators in root containment (mcp), git remote path trimming (apply), and legacy `FAIL name: reason` guard output (checks).
  - No check-then-read window: `repo.read` facts and pre-image hashing read through one file handle, and pre-image / worktree `.git` reads confirm the handle is the same inode `lstat` saw (a swap to a symlink reads as drift, never hashed).
  - `axiom doctor` refuses to probe a daemon whose `~/.axiom/daemon.json` names a non-loopback host, so a tampered state file cannot send the bearer token off the machine (same rule as the hook client).
- Updated dependencies [424297a]
  - @codai/axiom-schema@2.5.1
  - @codai/axiom-canon@2.5.1

## 2.5.0

### Patch Changes

- Updated dependencies [90def4c]
  - @codai/axiom-canon@2.5.0
  - @codai/axiom-schema@2.5.0

## 2.4.1

### Patch Changes

- @codai/axiom-canon@2.4.1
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

- Windows: deleting `.axiom/lock`, queue tickets and intents retries a transient sharing violation (`EPERM`/`EACCES`/`EBUSY` while another waiter reads the file) instead of failing the apply with `ERR_INTERNAL`; `lock.test` 25/25 under load (was ~1 in 20 full-suite runs).
- init/doctor canonicalize `--root` (realpath) before containment checks — macOS `/var` and Windows 8.3 roots no longer fail `ERR_CONTAINMENT` (9e315ae).
- Updated dependencies [77ebf23]
  - @codai/axiom-schema@2.4.0
  - @codai/axiom-canon@2.4.0

## 2.3.1

### Patch Changes

- @codai/axiom-canon@2.3.1
  - @codai/axiom-schema@2.3.1

## 2.3.0

### Patch Changes

- @codai/axiom-canon@2.3.0
  - @codai/axiom-schema@2.3.0

## 2.2.1

### Patch Changes

- @codai/axiom-canon@2.2.1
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

- Updated dependencies [801d29e]
- Updated dependencies [b51eb33]
- Updated dependencies [c8de39b]
- Updated dependencies [38ff1c0]
- Updated dependencies [02527d8]
- Updated dependencies [28a39a0]
- Updated dependencies [ae3d6a6]
  - @codai/axiom-schema@2.2.0
  - @codai/axiom-canon@2.2.0

## 2.1.0

### Patch Changes

- Updated dependencies [a483fe8]
- Updated dependencies [f70b6d2]
- Updated dependencies [40d88ee]
- Updated dependencies [40d88ee]
  - @codai/axiom-canon@2.1.0
  - @codai/axiom-schema@2.1.0

## 2.0.0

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

### Patch Changes

- f258a6e: Fix `op: "delete"` on POSIX: the pre-image backup is taken with a hardlink, and
  `rename(target, backup)` onto a hardlink of itself is a no-op on Linux/macOS, so
  deleted files were left in place. The commit step now unlinks the target after
  the backup is taken (`unlinkRetry`, same EBUSY/EPERM/EACCES retry policy as
  rename). Found by the first cross-OS CI run; Windows never exhibited it.
- Updated dependencies [f2e60b0]
  - @codai/axiom-schema@2.0.0
  - @codai/axiom-canon@2.0.0
