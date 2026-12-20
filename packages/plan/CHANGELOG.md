# @codai/axiom-plan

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
- Updated dependencies [b51eb33]
- Updated dependencies [c8de39b]
- Updated dependencies [38ff1c0]
- Updated dependencies [02527d8]
- Updated dependencies [28a39a0]
- Updated dependencies [ae3d6a6]
  - @codai/axiom-schema@2.2.0
  - @codai/axiom-canon@2.2.0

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

### Patch Changes

- Updated dependencies [a483fe8]
- Updated dependencies [f70b6d2]
- Updated dependencies [40d88ee]
- Updated dependencies [40d88ee]
  - @codai/axiom-canon@2.1.0
  - @codai/axiom-schema@2.1.0

## 2.0.0

### Patch Changes

- Updated dependencies [f2e60b0]
  - @codai/axiom-schema@2.0.0
  - @codai/axiom-canon@2.0.0
