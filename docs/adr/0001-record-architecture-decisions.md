# 1. Record architecture decisions

- **Status:** accepted
- **Date:** 2026-11-30

## Context

Decisions that change a contract - the guard's execution model, the manifest digest shape, the wire
between the MCP server and the editor plugins - were being made in pull requests and in chat, where
they are not findable six months later. The cost is a decision re-litigated from scratch.

## Decision

Every decision that changes a contract, a data shape or a boundary is written as a numbered file in
`docs/adr/`, one decision per file, with: title, status, date, context, decision, consequences. A
later decision that overturns an earlier one does not edit it - it adds a new file and marks the old
one `superseded by ADR-NNNN`, so the reasoning survives.

## Consequences

- The reason behind a contract is one file away from the contract.
- Superseding is cheaper than rewriting, so the record stays true instead of being tidied.
- A decision that is not written down is not yet a decision of this project.
