/**
 * `axiom demo incidents` (4.0, D-54 / S-1417+): the incident gallery.
 *
 * A documented, testable catalogue of the real field incidents AXIOM 4.0 was built from —
 * three weeks of production use of 3.0.0, as recorded in
 * `docs/research/2026-11-11-reality-check-2.md`. Each entry states what happened in the field,
 * the rule or deny that now catches it, and how to reproduce it.
 *
 * The subset of incidents that can be proven against the BUILT gate carries a `gateCase`
 * (a canned hook payload, the harness format, the expected decision and, when it matters, the
 * expected exit code and a policy profile). `demo.test.ts` drives every `gateCase` through the
 * in-process gate with a temp root and a temp HOME and asserts the decision — so the gallery is
 * not prose, it is a runnable proof (temp HOME matters: the machine's own
 * `~/.axiom/gate-profile.json` is `mode: warn` / `deny: []` and would relax every deny).
 *
 * This module is a CLI-verb writer (contract 8): it exports `demoMain` + `DEMO_USAGE` and is
 * wired by the integrator as `demo incidents`; it never touches the CLI table.
 */
import { parseArgs } from "node:util";
import type { CliIo } from "./fleet.js";

export const DEMO_USAGE =
  "usage: axiom demo incidents [--id <ID>] [--list] [--json]\n" +
  "  prints the real field incidents AXIOM was built from (what happened, the rule that catches\n" +
  "  it now, how to reproduce), one block per incident. --id selects one; --list prints ids.";

/** The decision a canned payload must produce when run through the gate. */
export type IncidentDecision = "allow" | "deny" | "ask";

/** A canned, reproducible proof of an incident: a hook payload that the gate judges. */
export interface IncidentGateCase {
  /** `--format` the harness is wired with. */
  format: string;
  /** The PreToolUse payload (the `{{ROOT}}` token is replaced with the temp root at run time). */
  payload: Record<string, unknown>;
  expected: IncidentDecision;
  /** Expected gate exit code when it matters (exit-code-only harnesses). */
  exit?: number;
  /** A policy profile the gate is run with (`--profile <tmp>`), for rules that need a pack. */
  profile?: Record<string, unknown>;
}

export interface Incident {
  id: string;
  title: string;
  area: string;
  happened: string;
  caughtBy: string;
  reproduce: string;
  gateCase?: IncidentGateCase;
}

/** Root token replaced by {@link materializePayload}; keeps the table pure data. */
const ROOT_TOKEN = "{{ROOT}}";

/** Deep-copy `payload`, replacing the `{{ROOT}}` token with `root` (the temp root at run time). */
export function materializePayload(
  payload: Record<string, unknown>,
  root: string,
): Record<string, unknown> {
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return v.includes(ROOT_TOKEN) ? v.replaceAll(ROOT_TOKEN, root) : v;
    if (Array.isArray(v)) return v.map(walk);
    if (typeof v === "object" && v !== null) {
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v)) out[k] = walk(val);
      return out;
    }
    return v;
  };
  return walk(payload) as Record<string, unknown>;
}

const HOUSE = { commands: { pack: "house" }, mode: "enforce" };

/**
 * The gallery. Ids are the finding ids of `2026-11-11-reality-check-2.md` (field forensics OPS-*,
 * payload/rule/daemon/apply findings A*-*, MCP findings MC-*), so every row can be traced back to
 * the audit. `caughtBy` names the module and the rule id that now covers the incident.
 */
export const INCIDENTS: readonly Incident[] = [
  {
    id: "OPS-2",
    title: "A bare dot operand read as the whole tree",
    area: "shell scan (shell-targets.ts)",
    happened:
      "Any write primitive with a bare `.` operand was reported as a destructive git command on the whole tree: 22 real hard denies in the field.",
    caughtBy:
      "wholeTree is set only for the destructive git forms (clean -f, reset --hard, checkout/restore .); `echo hi > .` and `touch .` are allowed, `git clean -f .` still denies.",
    reproduce:
      "axiom gate --stdin --format claude  < Bash payload `echo hi > .` (allow) vs `git clean -f .` (deny git.destructiveTree)",
    gateCase: {
      format: "claude",
      payload: {
        session_id: "demo",
        tool_name: "Bash",
        tool_input: { command: "echo hi > ." },
        cwd: ROOT_TOKEN,
      },
      expected: "allow",
    },
  },
  {
    id: "OPS-9",
    title: "The build rule fired on typechecks",
    area: "command rules (command-rules.ts)",
    happened:
      "house.buildUnqueued matched a plain `tsc --noEmit` / `pnpm typecheck`: 865 records, 39 percent of all non-allow decisions.",
    caughtBy:
      "split into house.typecheckUnqueued (advisory: true, once per session) and a separate blocking build rule; a typecheck is never a block.",
    reproduce:
      "axiom gate --stdin --format claude  < Bash payload `pnpm typecheck` under the `house` pack: an advisory, not a deny",
  },
  {
    id: "OPS-8",
    title: "Raw-regex house rules were defeatable",
    area: "command rules (command-rules.ts, rule-packs.ts)",
    happened:
      "15 of 22 house rules matched a raw regex over the whole command string: `git add -A; echo done` passed, `git stash drop # note` denied, and a quoted string in an edit could deny.",
    caughtBy:
      "semantic matchers over lexed command units (shell-lex); scripts/guard-parity.mjs pins the answers against the real shell guard.",
    reproduce:
      "axiom gate --stdin --format claude --profile <house> < Bash payload `git add -A` (deny house.gitAddAll)",
    gateCase: {
      format: "claude",
      payload: {
        session_id: "demo",
        tool_name: "Bash",
        tool_input: { command: "git add -A" },
        cwd: ROOT_TOKEN,
      },
      expected: "deny",
      profile: HOUSE,
    },
  },
  {
    id: "OPS-1",
    title: "A bash-shaped lexer ate the backslash on Windows",
    area: "shell scan (shell-lex.ts, shell-targets.ts)",
    happened:
      "`packages\\db\\.env` was judged as `packagesdb.env`, so a directory-anchored deny glob no longer matched.",
    caughtBy:
      "under win32 `\\` is always a path separator (ShellScanOptions.win32), independent of the shell the command resembles.",
    reproduce:
      "axiom gate --stdin --format claude  < Bash payload `type packages\\db\\.env` (operand resolved as packages/db/.env)",
  },
  {
    id: "OPS-13",
    title: "A leading cd did not move the operands that follow",
    area: "shell scan (shell-targets.ts)",
    happened:
      "59 percent of flagged shell commands `cd <slot>` first, so the relative operands after them were judged against the wrong directory.",
    caughtBy:
      "a leading `cd` / `Set-Location` / `pushd` / `git -C` is applied to the operands that follow in the same command.",
    reproduce:
      "axiom gate --stdin --format claude  < Bash payload `cd sub; rm -rf .env` (operand judged under sub/)",
  },
  {
    id: "A2-3",
    title: "Write tools with no name hint were never judged",
    area: "payload classification (gate-fast.ts)",
    happened:
      "mcp__fs__put, copy_file, save_file, patch_file and touch_file were classified `other` and allowed without a gate run.",
    caughtBy:
      "classification is a read-only name allowlist with default-defer; a `put` segment and the write hints classify a write, and anything with a path-like value goes to the full gate.",
    reproduce:
      "axiom gate --stdin --format auto  < payload `mcp__fs__put {path:'.env'}` (deny path.deny)",
    gateCase: {
      format: "auto",
      payload: {
        session_id: "demo",
        tool_name: "mcp__fs__put",
        tool_input: { path: ".env", content: "X=1" },
        cwd: ROOT_TOKEN,
      },
      expected: "deny",
    },
  },
  {
    id: "A2-2",
    title: "Only the first path key of a write was judged",
    area: "payload classification (gate-payload.ts)",
    happened:
      "rename_file {path, newPath} and move_file {path, destination} hid the real target behind the first path key.",
    caughtBy:
      "every path-key value is returned: destinations as writes, the source of a move/rename as a delete.",
    reproduce:
      "axiom gate --stdin --format auto  < payload `move_file {path:'.env', destination:'notes.txt'}` (deny path.deny)",
    gateCase: {
      format: "auto",
      payload: {
        session_id: "demo",
        tool_name: "move_file",
        tool_input: { path: ".env", destination: "notes.txt" },
        cwd: ROOT_TOKEN,
      },
      expected: "deny",
    },
  },
  {
    id: "A2-15",
    title: "Content under several keys was not scanned",
    area: "payload classification (gate-payload.ts)",
    happened:
      "content under `contents`, `code_edit`, `data`, `insert_text`, `edits[].newText` or a string array was not scanned for secrets.",
    caughtBy: "every content key is gathered, including string arrays.",
    reproduce:
      "axiom gate --stdin --format auto  < a write whose credential lives under `data`: noSecrets finds it",
  },
  {
    id: "A2-16",
    title: "A write tool with no path was denied",
    area: "payload classification (gate-payload.ts, gate.ts)",
    happened:
      "a write-named tool with no path-like value was denied ERR_UNSUPPORTED_OP, including AXIOM's own write tool.",
    caughtBy:
      "it is allowed and journalled as noTarget (no_target: true); file:// URIs are decoded to paths.",
    reproduce: "axiom gate --stdin --format auto  < payload `axiom_write {}` (allow, no_target)",
    gateCase: {
      format: "auto",
      payload: {
        session_id: "demo",
        tool_name: "mcp_axiom_axiom_write",
        tool_args: {},
        cwd: ROOT_TOKEN,
      },
      expected: "allow",
    },
  },
  {
    id: "A2-9",
    title: "An argv-array shell command was joined with spaces",
    area: "payload classification (gate-payload.ts)",
    happened:
      "a shell command sent as an argv array (for example [bash, -lc, 'git push --force']) was joined with spaces, destroying the nested argument and turning a deny into an allow.",
    caughtBy: "each element is quoted when the array is joined.",
    reproduce:
      "axiom gate --stdin --format copilot  < run_in_terminal whose `command` is ['bash','-lc','git push --force']",
  },
  {
    id: "A2-17",
    title: "Stdin timeouts and unknown payload shapes",
    area: "stdin policy (gate-fast.ts, gate.ts)",
    happened:
      "a 15 s hook timeout failed open on 107 of 12,828 standalone gate runs, and an unrecognised payload shape was not distinguished from an empty one.",
    caughtBy:
      "bytes received is reported; a timeout with 0 bytes or an empty closed stdin is allow+warn, while bytes/oversize/unparseable fails closed; an unknown-tool payload warns and journals (and denies on exit-code-only harnesses).",
    reproduce: "axiom gate --stdin --format claude  < empty stdin (allow + warning, exit 0)",
  },
  {
    id: "OPS-12",
    title: "Side-effect tools were classified as other",
    area: "payload classification (gate-fast.ts)",
    happened:
      "runSubagent, run_playwright_code, memory, create_and_run_task, Devin exec, Kiro execute_pwsh and Zed copy_path were classified `other` and never judged.",
    caughtBy: "they are classified by what their input carries (write or shell).",
    reproduce:
      "axiom gate --stdin --format auto --profile <house>  < create_and_run_task {command:'git push --force'} (deny house.forcePush)",
    gateCase: {
      format: "auto",
      payload: {
        session_name: "demo",
        tool_name: "create_and_run_task",
        tool_input: { command: "git push --force" },
        cwd: ROOT_TOKEN,
      },
      expected: "deny",
      profile: HOUSE,
    },
  },
  {
    id: "A3-5",
    title: "The deny document drifted between three copies",
    area: "deny documents (gate-format.ts, axiom-hook)",
    happened:
      "the fail-closed deny document existed in three places and had drifted: the Rust table and the daemon client had no `kiro` case, and Kiro reads exit 0 as allow.",
    caughtBy:
      "one table in gate-format.ts; the Rust copy is generated from it and a parity test runs every format and decision.",
    reproduce:
      "axiom gate --stdin --format kiro  < a denied payload: exit 2 with an EMPTY stdout (Kiro blocks on the exit code only)",
    gateCase: {
      format: "kiro",
      payload: {
        toolUse: { name: "fs_write", input: { path: ".env", content: "X=1" } },
        cwd: ROOT_TOKEN,
      },
      expected: "deny",
      exit: 2,
    },
  },
  {
    id: "A3-1",
    title: "A forged daemon state file allowed everything",
    area: "daemon (daemon-client.ts, serve --hook)",
    happened:
      "a same-user process could forge the daemon state file and both clients then allowed everything, hard codes included.",
    caughtBy:
      "a hard verdict is never delegated to the daemon; the state file is authenticated; a reused pid is detected by process start time.",
    reproduce:
      "axiom serve --hook, then tamper with the daemon state file: the next hook call falls back in-process and the hard deny still stands",
  },
  {
    id: "A3-3",
    title: "init --daemon wired a binary that is not on PATH",
    area: "hook wiring (hook-bin.ts)",
    happened:
      "init --daemon wired a bare `axiom-hook`, which an npm install never puts on PATH, so every tool call denied or failed open while doctor reported ok.",
    caughtBy:
      "resolveHookBin() finds the packaged binary and selfTestHook() runs one canned allow and one canned deny through it before it is wired; otherwise the node gate is used.",
    reproduce: "axiom setup doctor (reports the resolved hook bin and the self-test result)",
  },
  {
    id: "A2-20",
    title: "Observe-only hooks were journalled as enforced",
    area: "decision journal (decisions.ts)",
    happened:
      "enforced: true on 241,464 of 241,464 records while 23.5 percent came from observe-only hooks: the flag was taken from the daemon's environment, not the client's.",
    caughtBy: "the client sends the observe flag with the decision.",
    reproduce: "axiom stats (enforced vs observed counts match the hooks that produced them)",
  },
  {
    id: "A2-11",
    title: "Worktree and nested-root policy inheritance",
    area: "policy (policy.ts)",
    happened:
      "a linked worktree or a nested root could be decided by a weaker inner profile instead of the repository's policy.",
    caughtBy:
      "a worktree inherits the main clone's effective policy by content (not mtime); a nested root takes its nearest ancestor repository's policy as a floor.",
    reproduce:
      "a nested sub/.axiom with mode warn under a repo mode enforce: the repo's enforce still denies",
  },
  {
    id: "A2-14",
    title: "Unknown policy keys were swallowed silently",
    area: "policy (policy.ts)",
    happened:
      "an unknown key or enum value in a policy file was ignored, so a typo silently changed what the gate enforced.",
    caughtBy:
      "unknown keys at any depth are stripped with a warning and the stricter reading is taken; a BOM at the start of a policy file is ignored instead of denying everything.",
    reproduce:
      "an .axiom/axiom.json with a typo key: the gate warns and keeps the stricter reading",
  },
  {
    id: "SELF",
    title: "One write could switch AXIOM off",
    area: "self-protection (self-protect.ts, gate.ts)",
    happened:
      "under the default policy an agent could rewrite the policy file, the hook wiring and ~/.axiom/daemon.json with one allowed write, and warn mode relaxed the deny that covered the policy file.",
    caughtBy:
      "the built-in self-protection set (self.protect hard, self.harnessConfig ask) is identical in every mode and can never be overridden.",
    reproduce:
      "axiom gate --stdin --format auto  < Write {file_path:'.axiom/axiom.json'} (deny self.protect)",
    gateCase: {
      format: "auto",
      payload: {
        session_id: "demo",
        tool_name: "Write",
        tool_input: { file_path: ".axiom/axiom.json", content: "{}" },
        cwd: ROOT_TOKEN,
      },
      expected: "deny",
    },
  },
  {
    id: "MC-1",
    title: "Every 2026-era HTTP request returned 500",
    area: "MCP server (adapter.ts)",
    happened:
      "every well-formed 2026-07-28 request over `axiom mcp --http` returned HTTP 500: the factory and the handler each bundled their own copy of the SDK, so brand checks failed across chunks.",
    caughtBy:
      "one SDK seam (adapter.ts) plus a dist-level HTTP test and the conformance server suite that drive the BUILT bundle.",
    reproduce: "pnpm --filter @codai/axiom-conformance test (server suite over the built dist)",
  },
  {
    id: "A1-1",
    title: "A crash during commit lost pre-images",
    area: "apply (packages/apply)",
    happened:
      "a crash during the commit phase of apply could lose the pre-images, so a rollback could not restore the tree.",
    caughtBy:
      "the journal is flushed after every step that took a backup; rollback derives the backup path; a crash-matrix test kills a real child process mid-commit.",
    reproduce: "axiom plan apply <bundle> --confirm <digest>, then kill the process mid-commit",
  },
];

/** Non-ASCII -> `?`, so the human output is safe on any console. */
function ascii(s: string): string {
  return s.replace(/[^\x20-\x7e]/g, "?");
}

/** The decision and exit code a gate run produced for an incident's canned payload. */
export interface GateOutcome {
  decision: IncidentDecision;
  exit: number;
}

/**
 * Compare a `gateCase` expectation with the outcome of a real gate run. Empty array = the case
 * holds; a non-empty array names each mismatch. Exported so an external suite (the conformance
 * hook suite) can prove the same rows — and so a flipped expectation is *provably* able to fail.
 */
export function judgeGateCase(c: IncidentGateCase, r: GateOutcome): string[] {
  const failures: string[] = [];
  if (r.decision !== c.expected) {
    failures.push(`decision: expected ${c.expected}, got ${r.decision}`);
  }
  if (c.exit !== undefined && r.exit !== c.exit) {
    failures.push(`exit: expected ${c.exit}, got ${r.exit}`);
  }
  return failures;
}

/** Render one incident as a block of ASCII lines. */
export function renderIncident(i: Incident): string[] {
  const lines = [
    `${i.id}  ${i.title}`,
    `  area:      ${i.area}`,
    `  happened:  ${i.happened}`,
    `  caught by: ${i.caughtBy}`,
    `  reproduce: ${i.reproduce}`,
  ];
  return lines.map(ascii);
}

/**
 * `axiom demo incidents`. Exit 0 on success (even with no `--id` filter), 1 when a named id is
 * not in the catalogue, 2 on a usage error.
 */
export async function demoMain(argv: string[], io: CliIo): Promise<number> {
  let values: { id?: string; list?: boolean; json?: boolean };
  try {
    values = parseArgs({
      args: argv,
      options: { id: { type: "string" }, list: { type: "boolean" }, json: { type: "boolean" } },
      strict: true,
      allowPositionals: false,
    }).values;
  } catch (err) {
    io.stderr(`ERR_USAGE ${err instanceof Error ? err.message : String(err)}\n${DEMO_USAGE}`);
    return 2;
  }
  const wanted = values.id?.toLowerCase();
  const selected =
    wanted === undefined ? INCIDENTS : INCIDENTS.filter((i) => i.id.toLowerCase() === wanted);
  if (selected.length === 0) {
    io.stderr(`ERR_NOT_FOUND no incident with id ${values.id} (try --list)`);
    return 1;
  }
  if (values.list === true) {
    // Two spaces, not a tab: `ascii()` maps any char outside 0x20-0x7e (a tab included) to `?`.
    for (const i of selected) io.stdout(ascii(`${i.id}  ${i.title}`));
    return 0;
  }
  if (values.json === true) {
    io.stdout(JSON.stringify({ incidents: selected }, null, 2));
    return 0;
  }
  io.stdout(
    ascii(
      `AXIOM incident gallery: ${INCIDENTS.length} field incident(s) from docs/research/2026-11-11-reality-check-2.md`,
    ),
  );
  for (const i of selected) {
    io.stdout("");
    for (const line of renderIncident(i)) io.stdout(line);
  }
  return 0;
}
