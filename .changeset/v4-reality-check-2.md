---
"@codai/axiom-mcp": major
---

AXIOM 4.0 — the outcome of reality check #2 (three weeks of field use after 3.0.0).

- One policy resolver for the gate, the post hook, `doctor`, `stats`, `explain`, `fleet` and
  `check` / `apply`; the repository policy is a floor that a plan or a caller can only tighten.
- Built-in protection of AXIOM's own files and wiring in every mode.
- `setup init` writes `.axiom/axiom.json` with the portable `core` pack; the shared-clone
  workflow rules are an opt-in pack (`house` stays as an alias for both).
- Crash-safe apply (journal flushed per step, heartbeat lock, containment re-checked at commit).
- Verifiable decision journal, session undo on by default, governed overrides.
- MCP: an argument the declared input schema rejects is a coded tool error
  (`ERR_INVALID_INPUT`) like every other failure, instead of the SDK's plain-text
  "Input validation error: …" with no `code`. `tools/list` still advertises the true schema.
- `acp-proxy` also judges the agent's own client requests — `fs/write_text_file` as `Write` and
  `terminal/create` as `Bash` — and answers a denied one to the agent with a JSON-RPC error
  instead of forwarding it.
- `acp-proxy` remembers the tool calls a session announces in its `session/update` notifications:
  ACP's example sends only a `toolCallId` in the permission request, which previously meant "no
  target, allow". `session/resume` is now a `cwd` source too.
- **The `$ref` invariant is now enforced, and the advertised schema cannot drift from the spec.**
  The tool catalogue carries a `$defs` block plus `$ref`s — but only in the OUTPUT schemas of the
  five tools whose result type is genuinely recursive (the `axiom_axm_parse` AST, a check report's
  fact maps); JSON Schema has no other spelling for a cycle. Every INPUT schema is already
  self-contained, which is the half a client builds a call from and the half a previous fix had to
  flatten out of `axiom_plan_begin` because Gemini rejects a `$defs` loop and VS Code unrolls a
  `$ref` array into `{ "type": "array" }` with no `items` (a 400). `registerTool` now advertises
  through the same renderer `spec/tools.json` uses, with `reused: "inline"` so reuse can never
  introduce a ref, and a new guard (`check-no-ref-on-wire`) fails the build if an input schema
  gains one, if a `$ref` resolves to nothing, or if an array loses its `items` — naming the
  recursive outputs it allows instead of passing silently. The committed spec is byte-identical.
- **The decision journal redacts PII and unquoted credentials.** It filtered the pattern table to
  `kind === "secret"`, so an e-mail, a CNP or a card number in a command was written to disk
  verbatim, and the credential matcher's quote requirement let `API_TOKEN=…` / `--token=…` through.
  The journal now uses the whole table (a record that is written is gone; over-redacting is the
  cheap direction) plus a journal-only matcher for the unquoted form.

`apiVersion` stays `axiom.codai.ro/v3`. See `MIGRATION.md` for the 3 → 4 behaviour table.
