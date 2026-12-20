# Operate the gate

*Day two: the verbs and files you touch routinely once the gate is wired - health, policy changes, the warn-to-enforce rollout, the daemon, journal integrity, and what to do when a hook stops firing.*

The setup verbs are on [gate-first quickstart](../getting-started/gate-first-quickstart.md); this
page is what you do after it.

```mermaid
flowchart TD
  accTitle: Operating loop
  accDescr: Watch health, read decisions, tune the policy, cut over from warn to enforce, and keep the journal intact.
  D["setup doctor<br/>health"] --> S[setup stats / explain]
  S --> T[policy change]
  T --> C["warn or shadow -> enforce"]
  C --> J["journal verify / rotate / gc"]
  J --> D
```

## Health: `axiom setup doctor`

Run it after any of: upgrading the bin, changing the policy, wiring a new harness, or a report
that the gate did nothing. Each check is `ok`, `warn` or `fail` with a fix hint, and the exit code
is `0` unless a check **failed** (then `2`). `axiom setup doctor` executes the wired hook, so it
proves the hook actually runs rather than only that the file exists. `--fleet` (from the CLI's
fleet verbs) runs the same checks across many roots in one pass.

The checks that matter operationally:

| Check | Investigate when |
|---|---|
| `bin` | the `axiom` a hook finds on `PATH` is missing or a different version than the CLI you ran - the usual cause of "the hook does nothing". |
| `hook.*` | no `axiom gate --stdin` entry, or the hook file is not valid JSON. An `npx` entry does not count. |
| `gate.latency` | the p95 of `gate --stdin` is over budget - reach for the daemon (below). |
| `profile.*` / `gate.profile` | a policy file does not load. The gate then denies every write, which is fail-closed but usually a mistake. |
| `chain` / `journal` | the journal hash chain is broken, or there are interrupted journals - see journal integrity. |

## Read the decisions: `stats` and `explain`

`axiom setup stats` summarises the decision journal: how many calls were allowed, denied, asked,
warned or relaxed, latency per harness, and alarms such as a harness that stopped calling the hook
(silent-gate alarm) or hook timeouts. `axiom explain <command|path|last>` explains one decision -
rule id, the profile layer that decided, the matched path or command, and the fix.

`axiom report` renders a self-contained HTML report of the decisions (no external assets); it is
the artifact to attach to a change request that touched policy.

## Change the policy

The policy is the **`gate`** section of `.axiom/axiom.json`; the check profile is the **`checks`**
section. Both are described field by field in [profiles](../reference/profiles.md). Points to keep
in mind when editing:

- Layers, weakest to strongest: built-in default, then repo, then user (`~/.axiom/axiom.json`),
  then org (`AXIOM_ORG_POLICY` or the system path). Merge is **the stricter value wins**: `deny`,
  `ask` and `hard` lists union; `mode` `enforce` beats `warn`; `override: false` beats `true`.
- A linked worktree takes the main clone's effective policy as a floor; a nested root takes its
  nearest ancestor repository's policy as a floor. You do not have to duplicate policy into slots.
- Repository policy is a **floor** for `check` and `apply`: the plan and the caller may tighten it,
  never weaken it.
- Prefer generating rule edits from the journal rather than guessing: `axiom setup suggest-profile`
  proposes changes from the recorded decisions and **never writes the profile** - you review and
  apply. `axiom setup import-guard guard.ps1 -o commands.json` lifts an existing PowerShell guard's
  regex tables into `commands` entries.

## Roll out safely: warn, then shadow, then enforce

Three steps, in order:

1. **`warn` mode.** Set `"mode": "warn"`. Non-hard denies become warnings the agent sees; hard
   codes still deny. Run for a week and watch `axiom setup stats` and
   `axiom setup suggest-profile` for what would have been blocked.
2. **Shadow mode** (for replacing an existing guard). Set `"shadow": true`. The gate never denies
   and records what it *would* have decided, so you can replay parity against the old guard with
   `node scripts/guard-parity.mjs --replay .axiom/decisions.jsonl --guard guard.ps1`. See
   [command-rules](../guides/command-rules.md#shadow-mode-and-cutover).
3. **`enforce`.** Switch `"mode": "enforce"` (the value `axiom setup init` writes). Keep the old
   guard registered for a few days.

## The daemon

When `gate.latency` warns, run the resident daemon: `axiom hook daemon` (same as
`axiom serve --hook`) answers hooks over loopback in a few milliseconds instead of starting a Node
process per call. Responses are authenticated (token plus MAC); a client that cannot verify one
decides in-process, so a broken daemon degrades to the in-process gate rather than to allow. On
machines where the native hook binary self-tests cleanly, `axiom setup init` wires the native
client and the daemon; otherwise it wires the Node gate.

## Journal integrity

Two journals under `.axiom/`:

- the **apply journal** (`.axiom/journal/`), hash-chained in `chain.jsonl`, which drives rollback
  and crash recovery;
- the **decision journal** (`.axiom/decisions.jsonl`), redacted, which `explain`, `stats`,
  `report` and `setup suggest-profile` read.

Routines:

- `axiom journal verify` verifies the apply chain; `axiom journal verify --decisions` verifies the
  decision chain. A break exits `1` with the first bad `seq`.
- `axiom journal sessions` lists undo sessions (one row per agent and session, oldest first);
  `axiom journal undo --session <id> --dry-run` previews a restore.
- `axiom journal rotate` starts a new month's decision file; retention is governed by
  `journal.retentionDays`. `axiom gc` collects CAS objects and expired undo logs.
- A flipped or deleted journal line is a tampering signal, not a bug: treat it as such, and see the
  skill `debug-apply-journal` for reading a half-written apply.

## When the gate stops firing

A gate that never runs looks the same as a gate that allows everything. The silent-gate alarm in
`axiom setup stats` is the signal. Then, in order: `axiom setup doctor` (does the hook run?),
read the harness hook log, confirm the `bin` on `PATH` is the version you think, and check
`gate.timeout` (a slow hook that hits the harness timeout fails **open** on most harnesses). Never
resolve a silent gate by widening `deny`.

## Upgrades

1. `npm i -g @codai/axiom-mcp` (or the binary channel).
2. `axiom setup doctor` - the `bin` check confirms `PATH` resolves to the new version.
3. Re-read [MIGRATION](../reference/migration-3-to-4.md) for behaviour changes, and
   [CHANGELOG](../../CHANGELOG.md) for the release you moved to.
4. If a policy file is now read by a stricter resolver, `axiom setup doctor` fails the
   `profile.*` check with the file named; fix it before relying on the gate.
