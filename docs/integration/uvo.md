# UVO — prior art, not a dependency

*UVO (Universal Value Object) is a monetary-neutral economic protocol that cites AXIOM as **prior art** for content-addressed, fail-closed, two-phase-commit state transitions. It does **not** depend on AXIOM, and AXIOM does not integrate with it — the boundary is recorded in [ADR 0002](../adr/0002-uvo-interop-scope-and-boundary.md).*

**Status:** citation only (2026-12-11). No `.axiom/` policy, no PreToolUse hook, no MCP wiring and no package dependency exists in either repository.

## Why UVO cites AXIOM but does not depend on it

UVO is a **value protocol**: signed, canonically-encoded, deterministic state transitions, independent of any currency, chain, issuer or vendor. Its reference implementation is **Apache-2.0 and Rust**. AXIOM is **MIT, TypeScript/Node, single-operator and local**. The overlap between the two is conceptual — content-addressed commitment, fail-closed deterministic authorization, a two-phase apply — not a code or runtime coupling. So UVO adopts the **ideas** and cites them, and must not print AXIOM's `apiVersion` or predicate URIs as its own ([ADR 0002](../adr/0002-uvo-interop-scope-and-boundary.md), "Non-dependency note for consumers").

## The stable external interface a citing consumer may rely on

[ADR 0002](../adr/0002-uvo-interop-scope-and-boundary.md) declares these as the stable, citable surface:

- `apiVersion`
- `manifestDigest`
- the `ERROR_CODES` enum
- the attestation **predicate URIs**

Everything else — internal types, CLI nouns, profile keys — is internal and may change.

## The ceiling — what AXIOM does not provide

AXIOM is single-operator, local, deterministic and rule-based (no LLM anywhere). It provides **no** replication, **no** multi-party trust, **no** consensus and **no** economic semantics. "Transactional write gate" means *the local apply of a checked change is atomic and attested* — nothing more. UVO's economic, authority and conformance model is outside AXIOM's scope and must not be implemented here.

## Related

- [ADR 0002 — External-consumer stability scope, and the boundary an economic protocol may rely on](../adr/0002-uvo-interop-scope-and-boundary.md)
- [ADR 0003 — Domain ownership, predicate URIs, and the open-source licence policy](../adr/0003-domain-ownership-and-license.md)
- [Trust model](../concepts/trust-model.md)
