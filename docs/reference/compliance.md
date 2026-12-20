# Compliance mapping

*How AXIOM's features map to the control frameworks an audit usually reaches for - what each feature produces as evidence, and what it does NOT claim. A mapping, not a certification.*

> [!IMPORTANT]
> This page maps AXIOM capabilities to control *objectives*. It is not a certification, an audit
> opinion, or a statement that using AXIOM makes you compliant. The named framework identifiers
> are provided so you can put AXIOM in the right row of your own control matrix. Where a control
> needs organisational process, that process is yours.

## The evidence AXIOM produces

Everything below is a byproduct of running AXIOM, in files you can read and attach to an audit:

| Artifact | Where | What it proves |
|---|---|---|
| Decision journal | `.axiom/decisions.jsonl` (rotated: `.axiom/decisions/<YYYY-MM>.jsonl`) | One record per gate call: rule id, decision, redacted command, profile digest, harness, session. |
| Apply journal | `.axiom/journal/`, chained in `chain.jsonl` | Every step of a transactional apply by manifest digest, hash-chained. |
| Attestations | in-toto Statements (DSSE or Sigstore) | "This tree matches manifest M" ([apply](../spec/attestation/apply/v1.md)) and per-call decisions ([agent decision](../spec/attestation/agent-decision/v0.1.md)). |
| SARIF | `axiom plan check --format sarif` | Check findings for GitHub code scanning ([sarif](../guides/sarif.md)). |
| Reports | `axiom report`, `axiom setup stats` | A self-contained HTML report and counts/latency for a period. |

## SOC 2 (Trust Services Criteria)

| Criterion | AXIOM feature | Evidence |
|---|---|---|
| CC6.1 logical access | Path `deny`/`allow` globs, roots allowlist, no `cwd` fallback | Profile file; `setup doctor` output |
| CC6.6 / CC7.1 change detection | Content-addressed manifest, `preImage` re-check at commit | `manifestDigest`; failed re-check finding |
| CC7.2 monitoring | Decision journal, silent-gate alarm | `axiom setup stats`; `decisions.jsonl` |
| CC7.3 / CC8.1 change management | Digest-confirmed two-phase `apply`, rollback | Apply journal; `axiom journal verify` |
| CC6.8 malicious software | `content.noSecrets`, `deps.deny`, command packs | Check findings with predicate ids |

## ISO/IEC 27001:2022 (Annex A)

| Control | AXIOM feature |
|---|---|
| A.5.15 access control | Path `deny`/`allow`, roots allowlist |
| A.8.9 configuration management | One policy file, layered, stricter-wins merge; `setup doctor` validates it |
| A.8.15 logging | Decision journal and apply journal, hash-chained, redacted |
| A.8.16 monitoring | `setup stats` alarms, `explain` |
| A.8.28 secure coding | Whole-change-set checks and fail-closed predicates before a write |

## NIST SSDF (SP 800-218) and SLSA

| Practice | AXIOM feature |
|---|---|
| PW.4 reusable secure code | Plan -> canonical Manifest compilation, deterministic across OSes |
| PW.7 code review | `guard.external` predicates run your reviewers' scripts as checks |
| PS.1 protect code | Gate denies writes to `.git/**`, lockfiles, `.env*`, `node_modules` |
| PS.3 provenance | SLSA `buildType` for the compile step ([plan@v2](../spec/build/plan@v2.md)); apply, agent-decision attestations |
| RV.1 vulnerability identification | `deps.max` / `deps.deny` predicates; SARIF to code scanning |

## EU AI Act (Regulation (EU) 2024/1689), where AXIOM is a logging aid

| Article | Objective | AXIOM feature | Caveat |
|---|---|---|---|
| Art. 12 record-keeping | Automatic logging of events over a system's lifetime | Decision journal and apply journal, hash-chained | Retention and access control are yours; set `journal.retentionDays`. |
| Art. 14 human oversight | A human can intervene | `ask` decisions, `--require-human`, MCP elicitation ([human-confirm](../guides/human-confirm.md)) | The human must actually review. |
| Art. 15 accuracy/robustness | Resilience to errors | Fail-closed gate, two-phase commit with rollback | A gate, not a sandbox - see [evaluate](../getting-started/evaluate.md#what-it-is-not). |

This is a mapping of *mechanisms*; whether you are a provider or deployer of a high-risk system is
a legal question AXIOM does not answer.

## OWASP and supply chain

| Reference | AXIOM feature |
|---|---|
| OWASP ASVS v5 (V10 logging, V1 architecture) | Journal integrity, roots allowlist, fail-closed defaults |
| OWASP ACS (Agentic AI security) | Gate as a guardrail layer; command packs; self-protection |
| OpenSSF Scorecard / Best Practices | Pinned CI actions, guarded invariants, published provenance |

## What AXIOM does not do for compliance

- It does not classify data, run a DLP, or enforce retention outside `.axiom/`.
- It does not authenticate humans or store identity; it attributes decisions to a session and
  agent id, not to a verified person.
- It does not certify anything. Attestations prove what AXIOM did, under the keys you hold - they
  are only as trustworthy as your trust store.

For the legal and export questions specifically, see
[regulatory and export notes](regulatory.md). Legal templates live under `docs/legal/`.
