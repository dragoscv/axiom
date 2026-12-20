# Migrating 3.x to 4.0 - behaviour changes

*The behaviour that changed between 3.x and 4.0, and what to do about each. This is not the 2.x to 3.0 storage migration - that one is in [MIGRATION.md](../../MIGRATION.md#from-2x-to-30); 4.0 keeps the `axiom.codai.ro/v3` `apiVersion` and the policy file `version` 3.*

4.0 keeps every 3.x input working. What changes is behaviour: 4.0 is stricter and more explicit
about *when a change set is applied*, and it turns several 3.x defaults that could be silent into
ones that are refused or recorded. Read the row for anything your policy or workflow relies on.

| # | Behaviour | 3.x | 4.0 | What to do |
|---|---|---|---|---|
| 1 | Policy resolution | the gate read one profile file; `check`/`apply` read a check profile separately | one resolver feeds the gate, the post hook, doctor, stats, explain, fleet, check/apply and MCP resources; `axiom.json` with no `gate` key falls through to the legacy file, then the built-in default - never an empty deny list | Nothing, unless you relied on an empty effective deny list; `setup doctor` now fails that. |
| 2 | Layering | repo file only | built-in default < repo < user (`~/.axiom/axiom.json`) < org; merge is **the stricter value wins**; keys in an upper layer's `locked` cannot be changed below | Re-check a repo `mode: warn` under an org `enforce` layer: it still denies. |
| 3 | Repository policy as a floor | a plan or `--profile` could replace a repo check | the repository policy is always part of the result; a named profile and a plan can only add or tighten. A plan check whose `id` equals a profile check is refused unless structurally identical (`ERR_POLICY_FLOOR`) | If a plan duplicated a profile check, remove the plan check. |
| 4 | Plan guards | `guard.external` ran when allowed on the CLI | also requires `profile.facts.allowPlanGuards: true`; both switches, or the predicate yields `error` (fail closed) | Set the profile flag where you intend plan guards to run. |
| 5 | Self-protection | partly expressible as deny globs | built in and identical in every mode: policy files, `~/.axiom/**`, the hook file, bin uninstall/downgrade, home/root/repo-ancestor/`.git` targets | Remove any self-protection globs you added; they are now redundant. |
| 6 | Decision journal | a flat, redacted-when-relaxed log | hash-chained (`seq` + `prev`), `command` redacted on every non-allow record, monthly rotation, `decisions.head` anchor | Run `axiom journal verify --decisions`; nothing to change unless you parse the file - read it through the CLI. |
| 7 | Undo | opt-in | `setup init` writes `undo: true`; a payload with no session id gets a synthetic one; a bounded snapshot is taken before an allowed recursive delete | Re-run `axiom setup init` to pick up the default; review [undo](../guides/undo.md). |
| 8 | Command rules | regexes over the raw command string | matched through a shell lexer, so quoted text, comments and the next statement cannot trigger or satisfy a rule; new ids `self.uninstall`, `self.adminVerb`, `house.typecheckUnqueued`; topic packs `cloud`, `kubernetes`, `database`, `iac`, `secrets` | Check custom `commands` rules still fire the same way; move any that depended on raw-string matching. |
| 9 | Gate classification | some path keys were not judged | every path-key value is judged (destination = write, the source of a move/rename = delete); a write-named tool with no path-like value anywhere is **allowed and journaled** (`no_target`), `undetermined` stays for an unparseable write | None for normal use; expect fewer false denies. |
| 10 | Native hook and daemon | the Rust client had its own tables | one deny-document table shared with the Rust client (Kiro = exit 2); init wires the native client and daemon only where the hook self-test passes | Re-run `axiom setup init` to adopt the native client where it self-tests. |
| 11 | Overrides | a reason string | an override binds to a rule id, has per-session and per-hour budgets, and hard codes ignore it; `allow-once` codes are typed by the human | Re-read [command-rules](../guides/command-rules.md#overrides); budgets may surprise a noisy session. |
| 12 | New verbs | - | `explain`, `try`, `journal sessions`, `journal verify --decisions`, `journal rotate`, `setup off`/`on`/`remove`, `setup init --user`, `setup suggest`, `setup pin-policy`, `allow-once` | None; the 3.x verbs still work (hidden aliases). |
| 13 | MCP | - | the Streamable HTTP leg is validated (Host and Origin), and input that fails its schema returns `ERR_INVALID_INPUT` | Update a client that relied on a thrown error; the result now carries the code. |
| 14 | CLI docs | hand-written | `docs/reference/cli.md` is generated from one command table, with hand-written notes preserved per verb | Do not hand-edit generated sections; put prose in the `<!-- notes:... -->` block. |

## Things that did NOT change

- `apiVersion` stays `axiom.codai.ro/v3`; a plan written for 3.x compiles to the same digest.
- The policy file stays `version: 3` and `axiom.json`.
- Error codes remain a closed enum; only additions were made.
- The MCP tool names and the CLI verb aliases are unchanged; new verbs were added beside them.

## Order to adopt 4.0

1. Upgrade the bin and run `axiom setup doctor` (the `bin` check confirms `PATH`).
2. Re-run `axiom setup init` in each repository to adopt `undo: true`, the built-in
   self-protection and the native hook where it self-tests.
3. Run `axiom setup migrate` if you still carry `gate-profile.json` / `profiles/*.json`.
4. Run `axiom journal verify --decisions` once and pin `decisions.head` if you want tail
   truncation detection.
5. Skim `axiom setup stats` for a day for sudden denies; tune with `axiom setup suggest-profile`.

Release history and the exact entries are in [CHANGELOG.md](../../CHANGELOG.md).
