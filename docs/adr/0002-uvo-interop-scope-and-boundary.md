# ADR 0002 — External-consumer stability scope, and the boundary an economic protocol may rely on

- **Status:** proposed
- **Date:** 2026-12-07
- **Deciders:** Axiom maintainers
- **Context source:** `docs/reference/versioning.md` (prose today), `PLAN.md §1` (D-01…D-46)

## Context

An independent project — **UVO (Universal Value Object)**, a monetary-neutral economic protocol —
wants to **cite Axiom as prior art** for content-addressed, fail-closed, two-phase-commit state
transitions. To cite it honestly, a third party needs (a) a **stable, citable interface**, and (b)
an explicit statement of **what Axiom does NOT provide**. Today both live only as prose, so an
external consumer can only over-read the phrase "transactional write gate".

## Decision

1. **Declare the stable external interface.** The following are stable interfaces an external
   consumer may rely on and cite: `apiVersion`, `manifestDigest`, the `ERROR_CODES`, and the
   attestation **predicate URIs**. Everything else (internal types, CLI nouns, profile keys) is
   internal and may change.
2. **State the boundary explicitly.** Axiom is **single-operator, local, deterministic and
   rule-based (no LLM anywhere)**. It provides **no** replication, **no** multi-party trust, **no**
   consensus, and **no economic semantics**. "Transactional write gate" means *the local apply of a
   checked change is atomic and attested* — nothing more.
3. **Add the missing versioned wire spec.** Create `docs/spec/wire/v3.md` (Manifest, CheckReport,
   ApplyResult, predicate URIs) and `docs/spec/compatibility.md` (what triggers a major bump, the
   `isLegacyApiVersion()` guarantee, deprecation windows).
4. **Extend `docs/reference/versioning.md`** with an explicit *external-consumer* stability policy.

## Consequences

- UVO (and any external project) may cite Axiom as prior art **without** becoming dependent on it.
- The phrase "transactional write gate" gains a written, citable meaning and an explicit ceiling.

## Non-dependency note for consumers

Axiom is **MIT-licensed**, TypeScript/Node (no reusable Rust core), and local-only. A consumer whose
reference implementation is Apache-2.0 and Rust-based (e.g. UVO) must treat Axiom as **prior art,
not a dependency or a normative reference**, and must not print Axiom's `apiVersion` or predicate
URIs as its own.

## Note for the citing consumer (2026-12-11)

UVO's instruction set has since grown to **sixteen** kinds — the four most recent
are `Pledge` (GD-0008), `Lend` (GD-0009), `Attest` (GD-0010) and `Prove`
(GD-0011) — and its reference plus two independent implementations agree on every
frozen conformance vector. Axiom provides none of that economic or authority model
and must not implement it: the citation stays prior-art only.

## Related

- `docs/reference/versioning.md`, `PLAN.md §1`, `docs/concepts/trust-model.md`
- `E:\gh\uvo\research\axiom-inventory.md` (evidence), `E:\gh\uvo\cross-repo-docs\LANDING-MANIFEST.md`
