# Gate-first quickstart

*The five minutes that matter: install, wire the gate, watch it refuse a write the agent should not make, ask why, and then run one transactional apply. Every command on this page is executed in CI against the packed `@codai/axiom-mcp` tarball by `scripts/doc-test.mjs`.*

This is the gate-first path. If you would rather start from the whole-change-set side, read
[quickstart](quickstart.md) instead; the two pages share the same first three commands.

You need Node 22.14 or newer, or a standalone binary ([install.md](install.md) lists every
channel).

```sh
npm i -g @codai/axiom-mcp      # the global bin - hooks need it; npx is too slow for a hook
axiom --version                # the version the hook will run
cd /path/to/repo
axiom setup init               # MCP entry, PreToolUse hook, policy, .gitignore (idempotent)
axiom setup doctor             # bin, hook, gate latency, policy, journals; exit 2 when a check fails
```

`axiom setup init` writes an **enforcing** policy. It never overwrites a file it did not write:
JSON files are merged, a file that is not plain JSON is skipped with a note, and `--dry-run`
prints the diff without writing. Preview it first if you want to see exactly what changes.

```mermaid
flowchart LR
  accTitle: The gate-first path
  accDescr: Install the bin, wire the hook, watch the gate refuse a write, read the reason, then run one hash-gated apply.
  I[install + setup init] --> H["hook on every tool call"]
  H -->|write .env| D[deny: path.deny]
  H -->|git push --force| D2[deny: house.forcePush]
  D --> E[axiom explain last]
  D2 --> E
  E --> P["plan compile -> check -> apply --dry-run"]
```

## 1. Watch the gate refuse a write

Nothing special is needed to see the gate work: ask the agent to write `.env`, or to force-push.
The harness calls `axiom hook gate --stdin --format <harness>` before the tool runs, the gate
refuses the call, and the reason goes back to the agent (and to the hook's stderr):

```text
AXIOM GATE DENY path.deny: path matches a denied glob (.env)
AXIOM GATE DENY house.forcePush: Force-push rewrites remote history, --force-with-lease included; ask the user first.
```

You can run the same hook contract by hand, with a payload on stdin, without any harness:

```sh
echo '{"cwd":".","tool_name":"Write","tool_input":{"file_path":".env","content":"A=1"}}' | axiom hook gate --stdin --format auto
```

The command exits `0` and prints a deny document on stdout (an allow prints nothing). The
per-harness document shapes, the exit-code mapping and the resident daemon are in
[hooks.md](hooks.md).

## 2. Ask why

Every deny has a rule id, the profile layer that decided it, and a fix. `axiom explain` prints
them for the last decision, a command, or a path:

```sh
axiom explain last
```

```text
deny path.deny (.env)
  source : /repo/.axiom/axiom.json
  fix    : write the value into a tracked example file, or set the secret in the environment
```

`explain` also works before anything has been denied - point it at the command or path you are
wondering about. The related verbs are `axiom try` (replay canned calls through the wired hook),
`axiom setup stats` (decision counts and latency) and `axiom setup suggest-profile` (propose
profile changes from the recorded decisions; it never writes the profile).

Trying the gate before enforcing it? Set `"mode": "warn"` in the policy. Non-hard denies become
warnings the agent sees; the hard codes still deny. Every key: [profiles.md](../reference/profiles.md#gate-keys).

## 3. One transactional apply

The gate is the seatbelt. The guarantee - a change set applied as one rollback-able transaction -
is the pipeline. Make a plan, compile it to a canonical (content-addressed) manifest, check the
whole change set, and preview the apply:

```sh
axiom plan compile plan.json --root . -o bundle.json
axiom plan check bundle.json --root .
axiom plan apply bundle.json --root . --dry-run
```

Phase one (the dry run) stages nothing in your tree: it prints the unified diff and the
`manifestDigest`. When the diff is what you want, run phase two with that digest:

```sh
axiom plan apply bundle.json --root . --confirm sha256:<manifestDigest>
```

`--confirm` must equal `bundle.manifestDigest`, every file's prior hash is re-checked at commit,
and any failure rolls back to the byte-identical tree. What `.axiom/` then holds, and how to undo
it, is the subject of [what AXIOM stores](../concepts/what-axiom-stores.md) and
[undo](../guides/undo.md).

## 4. Where to go next

| You want to | Read |
|---|---|
| Understand the whole machine | [Pipeline](../concepts/pipeline.md) |
| Tune what your repo requires | [Checks](../guides/checks.md) and [Profiles](../reference/profiles.md) |
| Run it for a team, day to day | [Operate the gate](../guides/operate-the-gate.md) |
| Decide whether to adopt it | [Evaluate AXIOM](evaluate.md) |
| See the exact commands and flags | [CLI](../reference/cli.md) |

> [!NOTE]
> Every command above is run in CI by `scripts/doc-test.mjs` against the packed tarball in a
> throwaway root and HOME, so a documented command that stops working fails the build.
