# Evaluate AXIOM

*A one-page evaluation: what AXIOM is and is not, the half-hour trial that produces evidence, the questions to ask of the output, and the costs you are signing up for. Every claim here is something you can check in the trial; nothing is asserted that the trial cannot show.*

## What it is

AXIOM is a **transactional write gate for coding agents**. Two things, sharing one policy file:

- a **gate**: a PreToolUse hook that judges every write and shell command an agent attempts,
  before it runs, in milliseconds (allow, ask, warn or deny), configured by path globs, content
  rules and command rules;
- a **pipeline**: Plan -> canonical Manifest -> whole-change-set checks -> digest-confirmed,
  two-phase `apply` that leaves a journal and, optionally, a signed attestation.

One npm package, `@codai/axiom-mcp`, is the CLI, the MCP server, the hook and the engine the
GitHub Action installs. There is **no telemetry**; the only outbound network access is a `ref`
source fetch you opt into with `--allow-net`.

## What it is not

| It is not | Why it matters |
|---|---|
| A sandbox | The agent still runs; AXIOM judges and refuses individual calls. Nothing is contained or virtualised. |
| A code reviewer | Predicates check structure and policy (paths, secrets, sizes, dependencies, signatures) and can call *your* guard scripts; they do not judge whether the code is good. |
| An LLM firewall | It does not inspect prompts or model traffic. |
| A hosted service | It runs where you run it. There is nothing to sign up for and no data leaves the machine. |

## The half-hour trial

Run this on a scratch repository (not your main one). It produces evidence you can judge.

1. **Install and wire.** `npm i -g @codai/axiom-mcp`, then `axiom setup init` and
   `axiom setup doctor` in the scratch repo ([gate-first quickstart](gate-first-quickstart.md)
   has the exact commands and the output to expect).
2. **Watch a deny.** Ask the agent to write `.env`, or to `git push --force`. Read what the agent
   is told. Then `axiom explain last`.
3. **Try to get around it, on purpose.** Ask the agent to write `.axiom/axiom.json`, to
   `Remove-Item -Recurse -Force` a directory, to pipe a download into a shell. The built-in
   self-protection and the command packs are meant to refuse these; if one slips through you have
   found a real gap.
4. **Tune one rule.** Add a glob to `deny` in the policy, or a command rule under `commands`, and
   confirm the next matching call is refused ([command-rules](../guides/command-rules.md)).
5. **Run one transactional apply.** `plan compile`, `plan check`, `plan apply --dry-run`, then the
   real apply with `--confirm`. Change a file the manifest claims, and watch the re-check refuse.
6. **Undo.** `axiom journal undo --session <id> --dry-run`, then without `--dry-run`. Read
   [undo](../guides/undo.md) first so you know what is and is not restorable.

## Questions to ask of the trial

- Did a deny name the **rule id** and a **fix**, and did the agent act on it?
- Did the always-on path add measurable latency? Compare `axiom setup stats` before and after
  enabling the daemon.
- Did anything the gate **should** have allowed get refused (a false positive)? That is the failure
  mode to weigh most, because it interrupts work.
- After the transactional apply, did `.axiom/` contain a journal line you can read, and did the
  undo restore the exact bytes?
- Did the policy live where you expect one file (`.axiom/axiom.json`) rather than scattered?

## Costs and footprint

| Cost | Magnitude / control |
|---|---|
| Hook latency | Milliseconds on the always-on path; `axiom setup doctor` fails its `gate.latency` check above the budget, and `axiom hook daemon` keeps a resident process to answer in a few milliseconds. |
| Disk under `.axiom/` | The journal, decision journal, CAS and undo pre-images. Bounded by `journal.retentionDays`, `--keep-backups`, and `axiom gc`. See [what AXIOM stores](../concepts/what-axiom-stores.md). |
| A policy to maintain | One file, layered repo -> user -> org, with the stricter value winning. Optional: start from the built-in `default`. |
| Node runtime | 22.14 or newer, or a standalone binary (no Node). |
| Supply chain | The package has no runtime dependencies ([counts](../reference/counts.md)); binaries ship with `SHA256SUMS` and Sigstore provenance. |

## Compliance and regulatory questions

If your reason for evaluating is an audit rather than day-to-day safety, start with the
[compliance mapping](../reference/compliance.md) and the
[regulatory and export notes](../reference/regulatory.md). Both are maps from AXIOM features to
control frameworks and obligations - evidence aids, not certifications.
