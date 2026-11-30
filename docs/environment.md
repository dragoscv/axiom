# Environment

Every variable this repository reads, where it is read, and the default its reading line carries. The
table is GENERATED (2026-11-30) from the repository, not written by hand:

```bash
rg -o --no-filename -g '!node_modules' -g '!dist' 'process\.env\.[A-Z0-9_]+' .   # the names
rg -l "process\.env\.<NAME>\b" .                                                  # the readers
rg -n "process\.env\.<NAME>\s*\?\?" .                                            # the defaults
```

| variable | read by | default on the reading line |
| --- | --- | --- |
| `ACTIONS_ID_TOKEN_REQUEST_URL` | .\packages\checks\src\predicates\signature-keyless.test.ts (test/fixture only) | none on the reading line |
| `AXIOM_APPLY` | .\docs\integration\codai.md | none on the reading line |
| `AXIOM_GATE_CMD` | .\packages\mcp\src\opencode-plugin.ts | none on the reading line |
| `AXIOM_GATE_DAEMON` | .\packages\mcp\src\cli.ts, .\packages\mcp\src\daemon-client.ts | none on the reading line |
| `AXIOM_GATE_DAEMON_STRICT` | .\packages\mcp\src\daemon-client.test.ts (test/fixture only) | none on the reading line |
| `AXIOM_GATE_OBSERVE` | .\packages\mcp\src\decisions.test.ts (test/fixture only) | none on the reading line |
| `AXIOM_GATE_TIMEOUT_MS` | .\packages\mcp\src\opencode-plugin.ts | none on the reading line |
| `AXIOM_JOURNAL_USERNAME` | .\packages\mcp\src\decisions.test.ts (test/fixture only) | none on the reading line |
| `AXIOM_LOADED_BOX` | .\packages\apply\src\lock.test.ts, .\packages\checks\src\predicates\guard.test.ts (test/fixture only) | none on the reading line |
| `AXIOM_MANIFEST_DIGEST` | .\packages\checks\src\predicates\__fixtures__\guards\echo-stdin.mjs (test/fixture only) | none on the reading line |
| `AXIOM_OUT_ROOT` | .\docs\archive\v1\CHANGELOG-v1.md, .\docs\archive\v1\reports\RELEASE-NOTES-1.0.21.md | none on the reading line |
| `AXIOM_REPO_ROOT` | .\docs\archive\v1\CHANGELOG-v1.md, .\docs\archive\v1\reports\RELEASE-NOTES-1.0.22.md | none on the reading line |
| `AXIOM_ROOT` | .\packages\checks\src\predicates\__fixtures__\guards\echo-stdin.mjs (test/fixture only) | none on the reading line |
| `AXIOM_VISUAL_PROJECT` | .\scripts\visual-cloud\run.mjs | `"brivio-488003"` |
| `CI` | .\scripts\check-changeset-present.mjs, .\docs\research\2026-09-18-v1-test-audit.md | none on the reading line |
| `FAKE_MODE` | .\packages\mcp\src\opencode-plugin.test.ts (test/fixture only) | none on the reading line |
| `FAKE_OUT` | .\packages\mcp\src\opencode-plugin.test.ts (test/fixture only) | none on the reading line |
| `GIT_DIR` | .\packages\apply\src\git.test.ts (test/fixture only) | none on the reading line |
| `GUARD_CONCURRENCY` | .\scripts\run-guards.mjs | none on the reading line |
| `GUARD_COUNTER_DIR` | .\packages\checks\src\predicates\__fixtures__\guards\concurrent.mjs (test/fixture only) | none on the reading line |
| `GUARD_EXTRA` | .\packages\checks\src\predicates\__fixtures__\guards\env-leak.mjs (test/fixture only) | none on the reading line |
| `HOME` | .\packages\mcp\src\mcp-pin.ts | `process.env.HOME ?? homedir(` |
| `NPM_CONFIG_REGISTRY` | .\scripts\check-release-complete.mjs | `"https://registry.npmjs.org"` |
| `P` |  (test/fixture only) | none on the reading line |
| `PATH` | .\packages\vscode-axm\src\extension.ts | `process.env.Path ?? ""` |
| `S` |  (test/fixture only) | none on the reading line |
| `SECRET_X` | .\packages\checks\src\predicates\guard.test.ts, .\packages\checks\src\predicates\__fixtures__\guards\env-leak.mjs (test/fixture only) | none on the reading line |
| `USERNAME` | .\packages\mcp\src\serve.ts | `""` |
| `USERPROFILE` | .\packages\mcp\src\mcp-pin.ts | `process.env.HOME ?? homedir(` |

"none on the reading line" means the grep found no `?? <default>` beside the read. It does **not**
prove the value is required: a caller may pass one, and a multi-line expression is not matched by the
pattern. A reader marked *(test/fixture only)* is code that clears the variable rather than consuming
it. `.env.example` carries the same names without values, so a new checkout can see what exists.

## Runtime

`.nvmrc` pins the runtime to the floor declared in `package.json` (`engines.node`: `>=22.14`).
