# npm listing (`@codai/axiom-mcp`)

*The README shown on the npm page for `@codai/axiom-mcp`. Kept here so it is versioned with the docs and covered by the link checker; the package ships a copy as `packages/mcp/README.md`.*

**AXIOM is the transactional write gate for coding agents.** It sits between an agent and your
repository: every write and shell command the agent attempts is judged before it runs, and a change
set the agent submits is applied as one transaction you can undo byte for byte.

- **A gate in twelve harnesses** - Claude Code, Copilot CLI, VS Code, Codex, Cursor, Windsurf,
  Gemini CLI, Junie, Cline, Kiro, OpenCode and any ACP client. One policy decides which paths,
  secrets and commands are allowed, asked about or denied.
- **Digest-confirmed apply** - a change set compiles to a canonical manifest; `apply` runs only
  with the digest you inspected and re-checks every file's prior hash at commit.
- **Session undo** - restore every file one agent session wrote, including allowed writes outside
  the repository.
- **A journal you can read** - relaxed and recorded decisions go to a redacted, hash-chained
  journal; `axiom explain last` says which rule decided and how to fix it.
- **Attestations** - DSSE (Ed25519) signatures and in-toto statements that CI can verify.

**No telemetry.** AXIOM sends nothing anywhere. It reads and writes only the roots you allow and
`~/.axiom/`; the only outbound access is a `ref` source fetch you opt into with `--allow-net`.

## Install

```sh
npm i -g @codai/axiom-mcp      # the global bin - hooks need it; npx is too slow for a hook
cd your-repo
axiom setup init               # MCP entry, PreToolUse hook, policy, .gitignore
axiom setup doctor             # bin, hook, gate latency, policy, journals (exit 2 = a check failed)
```

The bin is also installed as **`axgate`**, in case another `axiom` is first on your `PATH`. Node
22.14 or newer is required; standalone binaries (no Node) and Homebrew are also available -
[install](../getting-started/install.md).

## Use

```sh
axiom explain last                                       # why the gate decided what it did
axiom plan compile plan.json --root . -o bundle.json     # Plan -> canonical Manifest
axiom plan check bundle.json --root .                    # whole-change-set checks
axiom plan apply bundle.json --root . --dry-run          # phase 1: diff + manifestDigest
axiom plan apply bundle.json --root . --confirm sha256:<digest>
axiom journal undo --session <id> --dry-run              # what a session wrote, and undo it
```

`axiom mcp --root <dir>` runs the MCP server (stdio, or Streamable HTTP with `--http`).

## Documentation

- [Documentation site](https://dragoscv.github.io/axiom/)
- [Gate-first quickstart](../getting-started/gate-first-quickstart.md)
- [CLI reference](cli.md) - every noun group, command and flag
- [MCP tools](mcp-tools.md)
- [Error codes](error-codes.md)

## License

[MIT](https://github.com/dragoscv/axiom/blob/main/LICENSE). Not affiliated with Axiom, Inc.; see
[regulatory and export notes](regulatory.md).
