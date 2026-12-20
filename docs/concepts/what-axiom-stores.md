# What AXIOM stores

*Everything AXIOM writes on a machine: which directory, what each file is for, how big it can get, what is redacted, and how to remove it. Nothing else is written anywhere, and nothing is sent anywhere.*

AXIOM reads the roots you allow and writes under two places: a repository's `.axiom/` directory,
and a per-user `~/.axiom/` directory. There is **no telemetry**; the only outbound network access
is a `ref` source fetch you opt into with `--allow-net`.

```mermaid
flowchart TD
  accTitle: Where AXIOM writes
  accDescr: Per-repository state under .axiom/ and per-user state under ~/.axiom/, plus an optional sidecar cache.
  R[repository root] --> A[".axiom/<br/>policy, journal, decisions, cas, manifests, backup, undo, trust"]
  H["~/.axiom/"] --> U["user gate policy, daemon state"]
  A -.-> G["axiom gc prunes cas + undo"]
```

## Per repository: `.axiom/`

| Path | Holds | Grows with / bounded by |
|---|---|---|
| `axiom.json` | The policy: `gate`, `checks`, `extends`. Hand-written, committed. | You |
| `gate-profile.json`, `profiles/*.json` | Legacy policy files, still read with one deprecation warning per run. | Migrate with `axiom setup migrate` |
| `journal/` (`chain.jsonl`) | The apply journal: one record per apply step, hash-chained, drives rollback and crash recovery. | One entry per terminal apply; prune with `axiom gc` |
| `decisions.jsonl`, `decisions/<YYYY-MM>.jsonl` | The decision journal: one record per gate call (allow/deny/ask/warn/relaxed), **command stored redacted**. | `record: true`, always for relaxed; bounded by `journal.retentionDays`, rotated with `axiom journal rotate` |
| `decisions.head` | Anchor of the newest decision line (`file`, `seq`, `hash`) for tamper detection. | Tiny |
| `cas/sha256/...` | Content-addressed blob store, when a plan uses `store: "cas"`. Bytes re-hashed on read. | Prune with `axiom gc` |
| `manifests/<hex>.json` | Stored manifests, when compile ran with `--root`. | `axiom gc` |
| `backup/<digest-hex>/...` | Pre-image backup sets for the last `--keep-backups` applies (default 3). | `--keep-backups` (0..1000), then `axiom gc` |
| `undo/` | Gate-side pre-images (with `undo: true`), so one session can be restored. | `journal.retentionDays`; `axiom gc` |
| `reports/` | Check reports from `plan check`. | You |
| `trust/` | `keys.json` (the signing trust store), `state.json` (the anti-rollback counter, HMAC-protected). | Keys you add |
| `intents/`, `queue/`, `lock` | Live apply intent registry, the FIFO lock queue and the single-writer lock. | Transient |
| `wt/` | Linked worktrees a `--pr` apply creates, removed when it finishes. | Transient |

## Per user: `~/.axiom/`

| Path | Holds |
|---|---|
| `axiom.json` / `gate-profile.json` | A user-level policy layer that tightens (never loosens) a repository's policy. |
| daemon state | Token and MAC used to authenticate resident-daemon responses. |

## What is deliberately NOT stored

- File content inside the canonical manifest - only digests travel there
  ([invariants](../concepts/invariants.md)).
- The full command of a denied or relaxed call - the decision journal stores a **redacted** command
  and the override reason, never the raw text (a `PGPASSWORD=...` in a command is not persisted).
- Anything outside the roots you allow, except the pre-images the gate captures for `undo` when a
  write it *allowed* was outside a root.
- Anything at all off the machine. There is no account and no phone-home.

## Removing it

- Repository state: `.axiom/` is git-ignored by `axiom setup init`; delete the directory to forget
  a repository (you lose its policy, journals and undo history).
- User state: delete `~/.axiom/`.
- Garbage: `axiom gc` collects CAS objects and expired undo logs; `axiom journal rotate` starts a
  new decision month so retention can drop the old one.

Sizes and retention keys are the ones in [operate-the-gate](../guides/operate-the-gate.md#journal-integrity);
the exact policy keys are in [profiles](../reference/profiles.md).
