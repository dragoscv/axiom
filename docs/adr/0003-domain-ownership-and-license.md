# ADR 0003 — Domain ownership, predicate URIs, and the open-source licence policy

- **Status:** proposed
- **Date:** 2026-12-07
- **Deciders:** Axiom maintainers
- **Closes:** `PLAN.md` D-41 (domain/trademark collision); reality-check P1

## Context

Axiom's predicate and `apiVersion` URIs reference domains the project does **not** own
(`axiom.dev`, `auxidus.dev`). `PLAN.md` D-41 already flags the `axiom` binary name colliding with
Axiom, Inc., and the `axgate` alias matters for citation. A project that wants to be **cited as
prior art by an external protocol** cannot publish normative URIs it does not control: a stable
predicate URI is a promise about a namespace.

Separately, Axiom is **MIT-licensed**. An external project (UVO) plans **Apache-2.0**; if any
cross-project reuse is ever intended, the two must be reconciled **before** a consumer assumes a
mapping, not after.

## Decision

1. **Own the namespaces we publish.** Either acquire the domains whose URIs appear in normative
   documents, or change those URIs to a namespace Axiom actually controls. Until then, mark such
   URIs **provisional** in the spec and do not present them as stable in the external-consumer
   scope (ADR 0002).
2. **File the name-collision decision.** Record the `axiom` bin vs Axiom, Inc. and `auxidus.dev`
   decisions as an ADR (not only a tracker row), because the name is printed in citations.
3. **Record the licence policy.** State MIT explicitly, and state the **cross-project reuse
   boundary**: MIT is inbound-compatible with Apache-2.0 projects that *depend* on Axiom, but UVO
   is **not** a dependency; no code is shared, so no licence mapping is created. If that changes,
   a dedicated ADR must precede it.

## Consequences

- External consumers can cite Axiom against a stable, owned namespace.
- The trademark/domain question stops being tribal knowledge and becomes a decision with a number.
- The licence boundary is explicit: prior-art citation ≠ code reuse.

## Related

- `PLAN.md §1` (D-41), `docs/reference/versioning.md`, ADR 0002
- `E:\gh\uvo\cross-repo-docs\LANDING-MANIFEST.md`
