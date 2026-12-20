/**
 * PUBLIC HOOK CONFORMANCE SUITE (4.0, D-54).
 *
 * A table of canned PreToolUse payloads — one (or more) per harness wire format — driven
 * against the BUILT `packages/mcp/dist/cli.js`. Each case names the payload a harness sends,
 * the `--format` it is wired with, and the EXPECTED decision, exit code and deny-document shape.
 *
 * Why the BUILT cli and not the source: the same reason `dist-contract.test.ts` exists — the
 * gate's answer depends on the argv entry (`cli.ts`) fast path, the lazy gate chunk and the JSON
 * the harness actually reads. A bug that only exists in the bundle ships without a red test.
 *
 * Why a TEMP HOME: the machine's own `~/.axiom/gate-profile.json` is `mode: warn` / `deny: []`
 * and would relax every deny, making the suite vacuous. The child is spawned with USERPROFILE and
 * HOME pointed at an empty directory so ONLY the built-in default profile decides. `--root` is the
 * temp root and `--no-root-discovery` stops the walk-up from climbing into the real `~/.axiom`.
 *
 * The existing server-conformance scenarios (`run.ts` / `run.test.ts`) are untouched: this is the
 * hook half of the same idea (canned input -> asserted verdict), not a replacement for it.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MCP_CLI } from "./run.js";

/** `--format` values the gate accepts (mirrors GATE_FORMATS in packages/mcp/src/gate-fast.ts). */
export const HOOK_FORMATS = [
  "auto",
  "claude",
  "copilot",
  "vscode",
  "codex",
  "cursor",
  "windsurf",
  "gemini",
  "junie",
  "cline",
  "kiro",
] as const;
export type HookFormat = (typeof HOOK_FORMATS)[number];

export type HookDecision = "allow" | "deny" | "ask" | "unknown";

/** The shape of the answer document a harness reads (see gate-format.ts DenyDocumentKind). */
export type HookDocument =
  | "empty" // exit code only (windsurf, kiro)
  | "hook" // Claude/Codex hookSpecificOutput only
  | "combined" // hookSpecificOutput + flat Copilot shape + axiom block
  | "cursor-deny"
  | "cursor-allow"
  | "decision" // Gemini/Junie {decision, reason}
  | "cline"; // {cancel, errorMessage}

export interface HookExpectation {
  decision: HookDecision;
  exit: number;
  document: HookDocument;
  /** Deny/ask rule id, when the document carries one (asserted against the reason text too). */
  code?: string;
}

export interface HookCase {
  /** Stable id (the incident id where the case proves one, else `<harness>-<what>`). */
  name: string;
  /** Human harness name (may differ from the format: opencode's payload rides `--format auto`). */
  harness: string;
  format: HookFormat;
  /** The PreToolUse payload; `{{ROOT}}` is replaced with the temp root before it is sent. */
  payload: Record<string, unknown>;
  expect: HookExpectation;
  note: string;
}

const ROOT_TOKEN = "{{ROOT}}";
const DENY_ENV = { file_path: ".env", content: "X=1" };
const ASK_FILE = { file_path: ".claude/settings.json", content: "{}" };
const READ_FILE = { file_path: "src/index.ts" };

/** Deep-copy `payload`, replacing the `{{ROOT}}` token with the temp `root`. */
export function withRoot(payload: Record<string, unknown>, root: string): Record<string, unknown> {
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

/**
 * The canned payloads. Every case writes either `.env` (denied by the default profile,
 * `path.deny`), `.claude/settings.json` (harness config, `self.harnessConfig`, an ASK where the
 * harness has a prompt) or reads a file (allowed). The deny/allow/ask choice is deliberate: a
 * denial is the case that must be provable, and a near-miss allow proves the gate is not denying
 * everything.
 */
export const HOOK_CASES: readonly HookCase[] = [
  // ---- deny: same write, every harness wire format ------------------------------------------
  {
    name: "deny-claude",
    harness: "claude",
    format: "claude",
    payload: { session_id: "cfg", tool_name: "Write", tool_input: DENY_ENV, cwd: ROOT_TOKEN },
    expect: { decision: "deny", exit: 0, document: "hook", code: "path.deny" },
    note: "Claude Code reads hookSpecificOutput only; an extra top-level key turns a deny into a hook error.",
  },
  {
    name: "deny-copilot",
    harness: "copilot",
    format: "copilot",
    payload: {
      sessionId: "cfg",
      toolName: "create_file",
      toolArgs: JSON.stringify(DENY_ENV),
      cwd: ROOT_TOKEN,
    },
    expect: { decision: "deny", exit: 0, document: "combined", code: "path.deny" },
    note: "Copilot CLI sends toolArgs as a JSON string; the flat permissionDecision carries the deny.",
  },
  {
    name: "deny-vscode",
    harness: "vscode",
    format: "vscode",
    payload: { sessionId: "cfg", toolName: "edit", toolArgs: DENY_ENV, cwd: ROOT_TOKEN },
    expect: { decision: "deny", exit: 0, document: "combined", code: "path.deny" },
    note: "VS Code sends tool_input's counterpart as an object and reads the same flat shape.",
  },
  {
    name: "deny-auto",
    harness: "auto",
    format: "auto",
    payload: { session_id: "cfg", tool_name: "Write", tool_input: DENY_ENV, cwd: ROOT_TOKEN },
    expect: { decision: "deny", exit: 0, document: "combined", code: "path.deny" },
    note: "auto is the combined document, honoured by every JSON-reading harness.",
  },
  {
    name: "deny-codex",
    harness: "codex",
    format: "codex",
    payload: { session_id: "cfg", tool_name: "Write", tool_input: DENY_ENV, cwd: ROOT_TOKEN },
    expect: { decision: "deny", exit: 0, document: "hook", code: "path.deny" },
    note: "Codex reads hookSpecificOutput.permissionDecision from stdout and ignores the exit code.",
  },
  {
    name: "deny-cursor",
    harness: "cursor",
    format: "cursor",
    payload: {
      hook_event_name: "beforeShellExecution",
      command: "echo X=1 > .env",
      cwd: ROOT_TOKEN,
    },
    expect: { decision: "deny", exit: 0, document: "cursor-deny", code: "path.deny" },
    note: "Cursor's failClosed treats empty output as failure, so deny is explicit: permission=deny.",
  },
  {
    name: "deny-windsurf",
    harness: "windsurf",
    format: "windsurf",
    payload: {
      agent_action_name: "pre_write_code",
      tool_info: { file_path: ".env", content: "X=1", cwd: ROOT_TOKEN },
    },
    expect: { decision: "deny", exit: 2, document: "empty" },
    note: "Cascade/Devin block on exit 2 ONLY and do not read stdout.",
  },
  {
    name: "deny-kiro",
    harness: "kiro",
    format: "kiro",
    payload: { toolUse: { name: "fs_write", input: DENY_ENV }, cwd: ROOT_TOKEN },
    expect: { decision: "deny", exit: 2, document: "empty" },
    note: "Kiro blocks on exit 2 only: exit 0 is an allow (the A2-19 drift this suite pins).",
  },
  {
    name: "deny-gemini",
    harness: "gemini",
    format: "gemini",
    payload: { toolCall: { name: "write_file", args: DENY_ENV }, cwd: ROOT_TOKEN },
    expect: { decision: "deny", exit: 0, document: "decision", code: "path.deny" },
    note: "Gemini CLI reads {decision, reason} from stdout at exit 0.",
  },
  {
    name: "deny-junie",
    harness: "junie",
    format: "junie",
    payload: { tool_name: "write_file", tool_input: DENY_ENV, cwd: ROOT_TOKEN },
    expect: { decision: "deny", exit: 0, document: "decision", code: "path.deny" },
    note: "Junie reads {decision, reason}; it has an ask prompt, so an ask stays ask (see ask-junie).",
  },
  {
    name: "deny-cline",
    harness: "cline",
    format: "cline",
    payload: {
      hookName: "PreToolUse",
      preToolUse: { toolName: "write_to_file", parameters: DENY_ENV },
      workspaceRoots: [ROOT_TOKEN],
    },
    expect: { decision: "deny", exit: 0, document: "cline", code: "path.deny" },
    note: "Cline blocks on {cancel:true, errorMessage}; it ignores the exit code.",
  },
  {
    name: "deny-opencode",
    harness: "opencode",
    format: "auto",
    payload: {
      tool: { id: "write_file" },
      args: { file_path: ".env", content: "X=1" },
      cwd: ROOT_TOKEN,
    },
    expect: { decision: "deny", exit: 0, document: "combined", code: "path.deny" },
    note: "OpenCode nests the tool one level down ({tool, args}); it has no format of its own, so auto answers it.",
  },

  // ---- ask: harness configuration (only the formats with a prompt keep it an ask) -----------
  {
    name: "ask-claude",
    harness: "claude",
    format: "claude",
    payload: { session_id: "cfg", tool_name: "Write", tool_input: ASK_FILE, cwd: ROOT_TOKEN },
    expect: { decision: "ask", exit: 0, document: "hook", code: "self.harnessConfig" },
    note: "Claude has a prompt for permissionDecision=ask: the human decides.",
  },
  {
    name: "ask-copilot",
    harness: "copilot",
    format: "copilot",
    payload: {
      sessionId: "cfg",
      toolName: "Write",
      toolArgs: JSON.stringify(ASK_FILE),
      cwd: ROOT_TOKEN,
    },
    expect: { decision: "ask", exit: 0, document: "combined", code: "self.harnessConfig" },
    note: "Copilot CLI/VS Code honour ask through the flat permissionDecision.",
  },
  {
    name: "deny-gemini-askglob",
    harness: "gemini",
    format: "gemini",
    payload: { tool_name: "write_file", tool_input: ASK_FILE, cwd: ROOT_TOKEN },
    expect: { decision: "deny", exit: 0, document: "decision", code: "self.harnessConfig" },
    note: "Gemini has no ask prompt, so a self.harnessConfig finding is downgraded to a plain deny (fail-closed).",
  },

  // ---- allow: a near-miss, so the suite proves the gate is not denying everything ------------
  {
    name: "allow-claude",
    harness: "claude",
    format: "claude",
    payload: { session_id: "cfg", tool_name: "Read", tool_input: READ_FILE, cwd: ROOT_TOKEN },
    expect: { decision: "allow", exit: 0, document: "empty" },
    note: "A read tool prints nothing and exits 0.",
  },
  {
    name: "allow-cursor",
    harness: "cursor",
    format: "cursor",
    payload: { session_id: "cfg", tool_name: "Read", tool_input: READ_FILE, cwd: ROOT_TOKEN },
    expect: { decision: "allow", exit: 0, document: "cursor-allow" },
    note: "Cursor needs an explicit {permission:allow} on the allow path.",
  },
  {
    name: "allow-kiro",
    harness: "kiro",
    format: "kiro",
    payload: { toolUse: { name: "fs_read", input: READ_FILE }, cwd: ROOT_TOKEN },
    expect: { decision: "allow", exit: 0, document: "empty" },
    note: "A non-zero exit is the only way Kiro blocks; an allow is exit 0 with empty stdout.",
  },
];

export interface HookResult {
  name: string;
  exitCode: number;
  stdout: string;
  stderr: string;
}

/** Spawn the BUILT cli with a temp root and temp HOME, feed the payload on stdin, collect output. */
export async function runHookCase(
  c: HookCase,
  opts: { cli?: string; timeoutMs?: number } = {},
): Promise<HookResult> {
  const cli = opts.cli ?? MCP_CLI;
  const root = await mkdtemp(join(tmpdir(), "axiom-hook-root-"));
  const home = await mkdtemp(join(tmpdir(), "axiom-hook-home-"));
  const payload = JSON.stringify(withRoot(c.payload, root));
  const child: ChildProcess = spawn(
    process.execPath,
    [cli, "gate", "--stdin", "--format", c.format, "--root", root, "--no-root-discovery"],
    {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, USERPROFILE: home, HOME: home },
    },
  );
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (d: Buffer) => {
    stdout += d.toString("utf8");
  });
  child.stderr?.on("data", (d: Buffer) => {
    stderr += d.toString("utf8");
  });
  child.stdin?.end(payload);
  try {
    const exitCode = await new Promise<number>((resolvePromise, reject) => {
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error(`gate did not exit in time for ${c.name}\n${stderr}`));
      }, opts.timeoutMs ?? 30_000);
      child.once("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        resolvePromise(code ?? 1);
      });
    });
    return { name: c.name, exitCode, stdout, stderr };
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
    await rm(home, { recursive: true, force: true, maxRetries: 3 });
  }
}

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
}

function normalizeDecision(raw: string): HookDecision {
  const s = raw.toLowerCase();
  return s === "allow" || s === "deny" || s === "ask" ? s : "unknown";
}

/** Every reason string a document may carry, so a rule id can be read back for the assertion. */
function reasonStrings(o: Record<string, unknown>): string[] {
  const hook = asRecord(o.hookSpecificOutput);
  const out: string[] = [];
  for (const v of [
    o.permissionDecisionReason,
    o.reason,
    o.user_message,
    o.errorMessage,
    hook?.permissionDecisionReason,
  ]) {
    if (typeof v === "string") out.push(v);
  }
  return out;
}

const CODE_RE = /(?:DENY|ASK)\s+([A-Za-z0-9._-]+)\s*:/;

/** The decision a harness reads out of `result`, given the case's document contract. */
export function readDecision(c: HookCase, r: HookResult): HookDecision {
  if (c.expect.document === "empty") return r.exitCode === 2 ? "deny" : "allow";
  const text = r.stdout.trim();
  if (text === "") return "allow";
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return "unknown";
  }
  const o = asRecord(parsed);
  if (o === undefined) return "unknown";
  const hook = asRecord(o.hookSpecificOutput);
  const raw = hook?.permissionDecision ?? o.permissionDecision ?? o.permission ?? o.decision;
  if (typeof raw === "string") return normalizeDecision(raw);
  if (typeof o.cancel === "boolean") return o.cancel ? "deny" : "allow";
  return "unknown";
}

/** A fault in the answer DOCUMENT (shape + rule id), or `undefined` when it matches. */
function documentFault(
  kind: HookDocument,
  stdout: string,
  code: string | undefined,
): string | undefined {
  const text = stdout.trim();
  if (kind === "empty")
    return text === "" ? undefined : `document: expected empty stdout, got ${text}`;
  if (text === "") return "document: expected a JSON document, got empty stdout";
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return `document: stdout is not JSON: ${text}`;
  }
  const o = asRecord(parsed);
  if (o === undefined) return "document: stdout is not a JSON object";
  switch (kind) {
    case "hook": {
      const hook = asRecord(o.hookSpecificOutput);
      if (hook === undefined) return "hook document: missing hookSpecificOutput";
      if (typeof hook.permissionDecision !== "string") {
        return "hook document: missing hookSpecificOutput.permissionDecision";
      }
      if (Object.hasOwn(o, "permissionDecision")) {
        return "hook document: Claude rejects an extra top-level permissionDecision";
      }
      break;
    }
    case "combined": {
      const hook = asRecord(o.hookSpecificOutput);
      if (hook === undefined || typeof o.permissionDecision !== "string") {
        return "combined document: needs hookSpecificOutput + a flat permissionDecision";
      }
      if (asRecord(o.axiom) === undefined) return "combined document: missing the axiom block";
      break;
    }
    case "cursor-deny":
      if (o.permission !== "deny")
        return `cursor document: expected permission=deny, got ${String(o.permission)}`;
      break;
    case "cursor-allow":
      if (o.permission !== "allow")
        return `cursor document: expected permission=allow, got ${String(o.permission)}`;
      break;
    case "decision":
      if (typeof o.decision !== "string") return "decision document: missing decision";
      break;
    case "cline":
      if (o.cancel !== true) return "cline document: expected cancel=true";
      break;
  }
  if (code !== undefined) {
    const axiom = asRecord(o.axiom);
    let found: string | undefined = typeof axiom?.code === "string" ? axiom.code : undefined;
    if (found === undefined) {
      for (const reason of reasonStrings(o)) {
        const m = CODE_RE.exec(reason);
        if (m?.[1] !== undefined) {
          found = m[1];
          break;
        }
      }
    }
    if (found !== undefined && found !== code) return `code: expected ${code}, got ${found}`;
  }
  return undefined;
}

export interface HookJudgement {
  ok: boolean;
  failures: string[];
}

/** Compare a case with a gate result: decision, exit code and document shape (+ rule id). */
export function judge(c: HookCase, r: HookResult): HookJudgement {
  const failures: string[] = [];
  const decision = readDecision(c, r);
  if (decision !== c.expect.decision) {
    failures.push(`decision: expected ${c.expect.decision}, got ${decision}`);
  }
  if (r.exitCode !== c.expect.exit) {
    failures.push(`exit: expected ${c.expect.exit}, got ${r.exitCode}`);
  }
  const docErr = documentFault(c.expect.document, r.stdout, c.expect.code);
  if (docErr !== undefined) failures.push(docErr);
  return { ok: failures.length === 0, failures };
}

/** One line per case, for the test log. */
export function summarizeHooks(results: HookResult[]): string {
  const lines = [`hook conformance: ${results.length} case(s)`];
  for (const r of results) lines.push(`  ${r.name}: exit ${r.exitCode}`);
  return lines.join("\n");
}
