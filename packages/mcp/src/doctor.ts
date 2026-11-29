/**
 * `axiom doctor` (S-702): is this machine + root wired correctly? Each check is
 * `ok | warn | fail | skip` with a message and a fix hint. Read-only apart from spawning the gate
 * (which never writes). Exit contract (cli-main): 0 when no check failed, 2 when any did —
 * warnings and skips never fail.
 */
import { execFile, spawn } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { journalStatus, lockStatus, verifyChain } from "@codai/axiom-apply";
import { loadProfile } from "@codai/axiom-checks";
import { DAEMON_PROTOCOL, HEALTH_PATH, readDaemonState } from "./daemon-proto.js";
import { GateProfileSchema } from "./gate.js";
import { findHookLogs, type HookLogStats, readHookLogStats } from "./hooklog.js";
import {
  ASK_MIN_VERSION,
  AXIOM_MCP_MAJOR,
  AXIOM_PKG_RE,
  axiomMcpSpecMajor,
  type BinLocator,
  binAtLeast,
  CLAUDE_HOOK_ENTRY,
  compareVersions,
  DAEMON_HEALTH_TIMEOUT_MS,
  defaultBinLocator,
  defaultHealthFetch,
  GATE_COMMAND_RE,
  GITIGNORE_LINES,
  gateCommandsOf,
  type HealthFetcher,
  hookArgvOf,
  INIT_FILES,
  isAxiomGateHook,
  isAxiomPostEntry,
  isCopilotPostEntry,
  isExecOnlyGateEntry,
  POST_MIN_VERSION,
  resolveHookProgram,
  STEER_MIN_VERSION,
} from "./init.js";
import { realDir } from "./roots.js";

export {
  ASK_MIN_VERSION,
  type BinLocator,
  compareVersions,
  DAEMON_HEALTH_TIMEOUT_MS,
  defaultBinLocator,
  defaultHealthFetch,
  type HealthFetcher,
  STEER_MIN_VERSION,
};

export type CheckStatus = "ok" | "warn" | "fail" | "skip";

export interface DoctorCheck {
  id: string;
  status: CheckStatus;
  message: string;
  hint?: string;
  /** This check has an allow-listed remedy `doctor --fix` can run (additive field). */
  fixable?: boolean;
  /** The remedy `doctor --fix` would run (an action/argv string, never a secret). */
  fix?: string;
}

export interface DoctorResult {
  root: string;
  ok: boolean;
  checks: DoctorCheck[];
  /**
   * Present only when the caller asked for `--fix` AND at least one remedy was considered: what
   * each remedy did (before -> after). Absent otherwise, so a read-only run is unchanged.
   */
  fixes?: FixOutcome[];
}

/** 80 % of the 5 s hook timeout every harness applies (and then fails OPEN). */
export const GATE_P95_FAIL_MS = 4000;
export const GATE_HOOK_TIMEOUT_MS = 5000;
export const GATE_PROBE_RUNS = 5;

/**
 * Measures one `gate --stdin` round trip; returns wall ms, the exit code and whether stdout
 * carried a deny document (since 2.4.1 a deny exits 0 — D-35).
 */
export type GateProbe = (
  root: string,
  payload: string,
) => Promise<{ ms: number; exit: number; denied?: boolean }>;

export const HOOK_LOG_P95_WARN_MS = 4000;
/** `failopen.copilot` stays a warning only when the gate p95 exceeds this share of the timeout. */
export const FAILOPEN_WARN_SHARE = 0.5;
/** VS Code / Copilot CLI default when a hook entry declares no timeout. */
export const COPILOT_DEFAULT_TIMEOUT_SEC = 30;

/** Locates `node` on PATH (absolute path) or `undefined`. */
export type NodeLocator = () => Promise<string | undefined>;

export interface DoctorOptions {
  root: string;
  /** This CLI's version (compared against the global bin). */
  version: string;
  /** Command that runs this CLI's gate: `[execPath, ...args]`. Absent → latency check warns. */
  gateCommand?: readonly string[];
  /** Test seams. */
  probe?: GateProbe;
  locateBin?: BinLocator;
  /** Home dir: daemon state (`<home>/.axiom/daemon.json`), `~/.junie/config.json`, VS Code logs. */
  home?: string;
  /** `%APPDATA%` for the VS Code log locator on win32. */
  appData?: string;
  platform?: NodeJS.Platform;
  healthFetch?: HealthFetcher;
  /** Explicit VS Code hook log files (skips the locator). */
  hookLogs?: readonly string[] | undefined;
  /** Test seam for `node.onPath`. */
  locateNode?: NodeLocator;
  /**
   * Run the allow-listed remedies for the checks that carry `fixable`. OFF unless set: only
   * `cli-main.ts`'s `cmdDoctor` sets it (from `--fix`), so no read-only path — `gate`, `stats`,
   * `explain`, a hook invocation or a plain `doctor` — can ever spawn a process or write a file.
   */
  fix?: boolean;
  /** Where `--fix` progress goes (the exact command before it runs). Default: discarded. */
  fixLog?: (line: string) => void;
  /** Test seam: the fix command runner. Default `execFile` with an argv array (never a shell). */
  runFixCommand?: FixCommandRunner;
}

function check(id: string, status: CheckStatus, message: string, hint?: string): DoctorCheck {
  return hint === undefined ? { id, status, message } : { id, status, message, hint };
}

/** A check the doctor can repair itself: `doctor --fix` runs exactly `fix` for it. */
function fixable(
  id: string,
  status: CheckStatus,
  message: string,
  hint: string,
  fix: string,
): DoctorCheck {
  return { id, status, message, hint, fixable: true, fix };
}

export function spawnGateProbe(command: readonly string[]): GateProbe {
  const [file, ...args] = command;
  const exe = file ?? "";
  /** One probe run; `stderr` is drained (never kept whole) so a chatty gate cannot block. */
  const run = (
    root: string,
    payload: string,
    extra: readonly string[],
  ): Promise<{ ms: number; exit: number; denied: boolean; stderr: string }> =>
    new Promise((resolve, reject) => {
      const t0 = performance.now();
      const child = spawn(exe, [...args, "gate", "--stdin", ...extra], {
        cwd: root,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
      let out = "";
      let err = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (c: string) => {
        if (out.length < 65_536) out += c;
      });
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (c: string) => {
        if (err.length < 4096) err += c;
      });
      const timer = setTimeout(() => child.kill(), GATE_HOOK_TIMEOUT_MS * 2);
      child.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once("close", (code) => {
        clearTimeout(timer);
        resolve({
          ms: performance.now() - t0,
          exit: code ?? -1,
          denied: /"permissionDecision"\s*:\s*"deny"/.test(out),
          stderr: err,
        });
      });
      child.stdin.end(payload);
    });
  return async (root, payload) => {
    if (file === undefined) throw new Error("empty gate command");
    // DX-18: the probe's own decisions must not reach the journal (contract §6: the caller passes
    // `dryRun`). An INSTALLED gate older than 4.0 rejects the flag, so retry without it — the probe
    // then journals exactly as it always did instead of reporting "probe did not run".
    const first = await run(root, payload, ["--dry-run"]);
    const rejected = first.exit !== 0 && /Unknown option '--dry-run'|ERR_USAGE/.test(first.stderr);
    const r = rejected ? await run(root, payload, []) : first;
    return { ms: r.ms, exit: r.exit, ...(r.denied ? { denied: true } : {}) };
  };
}

function p95(samples: readonly number[]): number {
  const s = [...samples].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(s.length * 0.95) - 1)] ?? 0;
}

/**
 * JSONC → JSON: drop `//` and `/* *\/` comments and trailing commas, leaving string contents
 * intact. VS Code's `.vscode/mcp.json` and `.claude/settings.json` are JSONC; reading them as
 * strict JSON reported a well-formed brivio `mcp.json` as "not valid JSON" (2026-09-27).
 */
export function stripJsonc(text: string): string {
  let out = "";
  let i = 0;
  let inStr = false;
  while (i < text.length) {
    const c = text[i] as string;
    const n = text[i + 1];
    if (inStr) {
      out += c;
      if (c === "\\") {
        out += n ?? "";
        i += 2;
        continue;
      }
      if (c === '"') inStr = false;
      i++;
    } else if (c === '"') {
      inStr = true;
      out += c;
      i++;
    } else if (c === "/" && n === "/") {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (c === "/" && n === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i += 2;
    } else {
      out += c;
      i++;
    }
  }
  return out.replace(/,(\s*[}\]])/g, "$1");
}

export async function readJsonFile(
  abs: string,
): Promise<{ doc?: unknown; error?: string } | undefined> {
  let text: string;
  try {
    text = await readFile(abs, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    return { error: (err as Error).message };
  }
  try {
    return { doc: JSON.parse(stripJsonc(text)) as unknown };
  } catch (err) {
    return { error: `not valid JSON(C): ${(err as Error).message}` };
  }
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Tool names declared by the committed `spec/tools.json`, or `undefined` when it is malformed. */
function specToolNames(doc: unknown): string[] | undefined {
  if (!Array.isArray(doc)) return undefined;
  const names: string[] = [];
  for (const entry of doc) {
    if (!isRecord(entry) || typeof entry.name !== "string") return undefined;
    names.push(entry.name);
  }
  return names;
}

/**
 * S-1409: does the catalogue this build SERVES match the committed `spec/tools.json`? The spec is
 * GENERATED from the registry (`pnpm --filter @codai/axiom-mcp build:spec`) and is what consumers
 * read; when the binary serves a different tool set than the file on disk the drift is silent and
 * shows up in someone else's harness. A drift is a warning, never a failure (a stale spec does not
 * break an install), and an unreadable spec is a skip, not a fault.
 *
 * `served` is the tool-name list a server instance advertises; the default is this build's full
 * registry, which is what the package ships.
 */
export async function checkSpecTools(served?: readonly string[]): Promise<DoctorCheck> {
  const names = served ?? (await import("./tools.js")).TOOL_DEFS.map((t) => t.name);
  const abs = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "spec", "tools.json");
  const file = await readJsonFile(abs);
  if (file === undefined) return check("spec.tools", "skip", `no committed spec at ${abs}`);
  if (file.error !== undefined) {
    return check("spec.tools", "skip", `committed ${abs} unreadable: ${file.error}`);
  }
  const specNames = specToolNames(file.doc);
  if (specNames === undefined) {
    return check("spec.tools", "skip", `committed ${abs} is not an array of { name } entries`);
  }
  const servedSet = new Set(names);
  if (servedSet.size === specNames.length && specNames.every((n) => servedSet.has(n))) {
    return check(
      "spec.tools",
      "ok",
      `served catalogue matches spec/tools.json (${specNames.length} tools)`,
    );
  }
  const specSet = new Set(specNames);
  const differing = [...new Set([...servedSet, ...specNames])].filter(
    (n) => specSet.has(n) !== servedSet.has(n),
  );
  const shown = differing.slice(0, 5).join(", ");
  const more = differing.length > 5 ? ` (+${differing.length - 5} more)` : "";
  return check(
    "spec.tools",
    "warn",
    `served ${servedSet.size} tool(s), spec has ${specNames.length} — differing: ${shown}${more}`,
    "regenerate the committed spec: pnpm --filter @codai/axiom-mcp build:spec",
  );
}

const NPX_RE = /\bnpx\b/;

function copilotHookWired(doc: unknown): boolean {
  if (!isRecord(doc) || !isRecord(doc.hooks) || !Array.isArray(doc.hooks.preToolUse)) return false;
  return doc.hooks.preToolUse.some((h) => {
    if (!isRecord(h)) return false;
    const cmd = [h.exec, ...(Array.isArray(h.args) ? h.args : []), h.bash, h.powershell, h.command]
      .filter((x): x is string => typeof x === "string")
      .join(" ");
    return /\baxiom\b/.test(cmd) && /\bgate\b/.test(cmd) && !NPX_RE.test(cmd);
  });
}

/** Every gate entry is exec-only: VS Code (command/bash/powershell only) never runs it. */
function copilotHookExecOnly(doc: unknown): boolean {
  if (!isRecord(doc) || !isRecord(doc.hooks) || !Array.isArray(doc.hooks.preToolUse)) return false;
  const gate = doc.hooks.preToolUse.filter((h) => copilotHookWired({ hooks: { preToolUse: [h] } }));
  return gate.length > 0 && gate.every(isExecOnlyGateEntry);
}

export function hookList(doc: unknown, event: string): unknown[] {
  if (!isRecord(doc) || !isRecord(doc.hooks)) return [];
  const list = doc.hooks[event];
  return Array.isArray(list) ? list : [];
}

/**
 * The effective timeout (ms) of the Copilot gate hook entries in `.github/hooks/axiom-gate.json`:
 * the smallest declared `timeoutSec` (or `timeout`, seconds), the harness default when an entry
 * declares none, `undefined` when no gate entry exists.
 */
export function copilotHookTimeoutMs(doc: unknown): number | undefined {
  const entries = hookList(doc, "preToolUse").filter(
    (h) =>
      isRecord(h) && !isCopilotPostEntry(h) && copilotHookWired({ hooks: { preToolUse: [h] } }),
  ) as Record<string, unknown>[];
  if (entries.length === 0) return undefined;
  const secs = entries.map((e) => {
    const v = typeof e.timeoutSec === "number" ? e.timeoutSec : e.timeout;
    return typeof v === "number" && v > 0 ? v : COPILOT_DEFAULT_TIMEOUT_SEC;
  });
  return Math.min(...secs) * 1000;
}

function gateHookNoNpx(h: unknown): boolean {
  return (
    isAxiomGateHook(h) && !(isRecord(h) && typeof h.command === "string" && NPX_RE.test(h.command))
  );
}

/** Claude / Codex / Gemini / Junie shape: `hooks[event][].hooks[]`. */
function nestedWired(event: string): (doc: unknown) => boolean {
  return (doc) =>
    hookList(doc, event).some(
      (e) => isRecord(e) && Array.isArray(e.hooks) && e.hooks.some(gateHookNoNpx),
    );
}

function flatGateEntries(doc: unknown, event: string): Record<string, unknown>[] {
  return hookList(doc, event).filter(
    (e): e is Record<string, unknown> =>
      isRecord(e) &&
      typeof e.command === "string" &&
      GATE_COMMAND_RE.test(e.command) &&
      !NPX_RE.test(e.command),
  );
}

/** Cursor / Windsurf shape: `hooks[event][]` with a `command`. */
function flatWired(events: readonly string[]): (doc: unknown) => boolean {
  return (doc) => events.some((e) => flatGateEntries(doc, e).length > 0);
}

type Bin = Awaited<ReturnType<BinLocator>>;

/** The remedy the `bin` check names, pinned to the version this CLI runs. */
function binFix(version: string): string {
  return `npm install -g @codai/axiom-mcp@${version}`;
}

function checkBin(opts: DoctorOptions, bin: Bin): DoctorCheck {
  if (bin === undefined) {
    return fixable(
      "bin",
      "warn",
      "global `axiom` is not on PATH — hooks calling `axiom gate` will fail (and harnesses fail open)",
      "npm install -g @codai/axiom-mcp",
      binFix(opts.version),
    );
  }
  if (bin.version === undefined) {
    return check("bin", "warn", `axiom at ${bin.path}; version unknown`);
  }
  if (bin.version !== opts.version) {
    return fixable(
      "bin",
      "warn",
      `global axiom ${bin.version} (${bin.path}) differs from this CLI ${opts.version}`,
      "npm install -g @codai/axiom-mcp@latest",
      binFix(opts.version),
    );
  }
  return check("bin", "ok", `axiom ${bin.version} at ${bin.path}`);
}

interface HookFile {
  id: string;
  /** Display path (root-relative, or `~/…` for user-level files). */
  rel: string;
  abs: string;
  wired: (doc: unknown) => boolean;
  /** Extra warning for a wired file (e.g. Cursor without failClosed). */
  extra?: (doc: unknown) => DoctorCheck | undefined;
  /**
   * S-1203: what fails OPEN for this wired harness (timeout / crash / odd exit); undefined when
   * the entry already carries the harness's fail-closed knob or the harness has none to miss.
   */
  failOpen?: (doc: unknown) => DoctorCheck | undefined;
  /** S-1205: PostToolUse wiring for harnesses that have one AXIOM uses. */
  post?: (doc: unknown, bin: Bin) => DoctorCheck;
}

const DAEMON_MITIGATION =
  "keep the gate far below the timeout: `axiom init --daemon` (resident gate) and `axiom doctor` gate.latency";

function failOpenCheck(harness: string, what: string, hint: string): DoctorCheck {
  return check(`failopen.${harness}`, "warn", what, hint);
}

/** Every gate hook object of a nested-shape event (`hooks[event][].hooks[]`). */
function nestedGateHooks(doc: unknown, event: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const e of hookList(doc, event)) {
    if (!isRecord(e) || !Array.isArray(e.hooks) || isAxiomPostEntry(e)) continue;
    for (const h of e.hooks) if (isRecord(h) && gateHookNoNpx(h)) out.push(h);
  }
  return out;
}

function claudeFailOpen(doc: unknown): DoctorCheck | undefined {
  const hooks = nestedGateHooks(doc, "PreToolUse");
  if (hooks.length === 0 || hooks.every((h) => h.onFailure === "block")) return undefined;
  return failOpenCheck(
    "claude",
    `${INIT_FILES.claudeSettings}: an axiom gate hook has no "onFailure": "block" — Claude Code lets the tool run when the gate times out, cannot start, exits other than 0/2 or prints invalid JSON`,
    'add "onFailure": "block" (Claude Code ≥ 2.1.295) to the axiom hook — axiom init --force',
  );
}

function copilotFailOpen(doc: unknown): DoctorCheck | undefined {
  const entries = hookList(doc, "preToolUse").filter(
    (h) =>
      isRecord(h) && !isCopilotPostEntry(h) && copilotHookWired({ hooks: { preToolUse: [h] } }),
  ) as Record<string, unknown>[];
  if (entries.length === 0) return undefined;
  const noTimeout = entries.some((e) => e.timeoutSec === undefined && e.timeout === undefined);
  return failOpenCheck(
    "copilot",
    `${INIT_FILES.copilotHook}: VS Code Local treats a gate timeout, crash or exit other than 0/2 as a non-blocking warning; Copilot CLI and the cloud agent deny on crash but always fail open on timeout — no harness knob makes this fail-closed`,
    noTimeout
      ? `set "timeoutSec" explicitly (default 30 s); ${DAEMON_MITIGATION}`
      : DAEMON_MITIGATION,
  );
}

function nestedFailOpen(harness: string, rel: string, event: string, what: string) {
  return (doc: unknown): DoctorCheck | undefined => {
    const hooks = nestedGateHooks(doc, event);
    if (hooks.length === 0) return undefined;
    const noTimeout = hooks.some((h) => h.timeout === undefined);
    return failOpenCheck(
      harness,
      `${rel}: ${what}`,
      noTimeout ? `set "timeout" on the axiom hook; ${DAEMON_MITIGATION}` : DAEMON_MITIGATION,
    );
  };
}

function windsurfFailOpen(rel: string) {
  return (doc: unknown): DoctorCheck | undefined =>
    flatGateEntries(doc, "pre_write_code").length +
      flatGateEntries(doc, "pre_run_command").length ===
    0
      ? undefined
      : failOpenCheck(
          "windsurf",
          `${rel}: Windsurf/Devin blocks only on exit 2 — a gate that crashes or exits otherwise lets the action proceed, and there is no fail-closed option`,
          DAEMON_MITIGATION,
        );
}

function postCheck(
  harness: string,
  rel: string,
  event: string,
  isPost: (v: unknown) => boolean,
  preWired: (doc: unknown) => boolean,
) {
  return (doc: unknown, bin: Bin): DoctorCheck => {
    const id = `hook.post.${harness}`;
    const wired = hookList(doc, event).some(isPost);
    if (!wired) {
      return check(
        id,
        "warn",
        preWired(doc)
          ? `${rel} has no ${event} post-write check — shell writes the PreToolUse scan cannot see go unreported`
          : `${rel} has no ${event} post-write check`,
        "axiom init --upgrade",
      );
    }
    if (bin?.version !== undefined && !binAtLeast(bin, POST_MIN_VERSION)) {
      return check(
        id,
        "warn",
        `${rel} runs \`axiom gate --post\` but the global axiom is ${bin.version} (< ${POST_MIN_VERSION}) and rejects the flag`,
        "npm install -g @codai/axiom-mcp@latest",
      );
    }
    return check(id, "ok", `${rel} runs the ${event} post-write check`);
  };
}

function cursorFailClosed(doc: unknown): DoctorCheck | undefined {
  const entries = [
    ...flatGateEntries(doc, "preToolUse"),
    ...flatGateEntries(doc, "beforeShellExecution"),
  ];
  if (entries.every((e) => e.failClosed === true)) return undefined;
  return check(
    "hook.cursor",
    "warn",
    `${INIT_FILES.cursorHooks}: an axiom gate entry lacks "failClosed": true — Cursor lets the tool run when the gate crashes or times out`,
    'add "failClosed": true to every axiom entry (axiom init --force)',
  );
}

async function nonEmptyJson(abs: string): Promise<boolean> {
  const r = await readJsonFile(abs);
  return (
    r !== undefined && (r.error !== undefined || (isRecord(r.doc) && Object.keys(r.doc).length > 0))
  );
}

async function hookFiles(root: string, home: string): Promise<HookFile[]> {
  const at = (rel: string) => path.join(root, rel);
  // Devin Desktop reads the legacy .windsurf/hooks.json only when .devin/hooks.json is missing/empty.
  const windsurfRel = (await nonEmptyJson(at(INIT_FILES.devinHooks)))
    ? INIT_FILES.devinHooks
    : INIT_FILES.windsurfHooks;
  return [
    {
      id: "hook.copilot",
      rel: INIT_FILES.copilotHook,
      abs: at(INIT_FILES.copilotHook),
      wired: copilotHookWired,
      failOpen: copilotFailOpen,
      post: postCheck(
        "copilot",
        INIT_FILES.copilotHook,
        "postToolUse",
        isCopilotPostEntry,
        copilotHookWired,
      ),
    },
    {
      id: "hook.claude",
      rel: INIT_FILES.claudeSettings,
      abs: at(INIT_FILES.claudeSettings),
      wired: nestedWired("PreToolUse"),
      failOpen: claudeFailOpen,
      post: postCheck(
        "claude",
        INIT_FILES.claudeSettings,
        "PostToolUse",
        isAxiomPostEntry,
        nestedWired("PreToolUse"),
      ),
    },
    {
      id: "hook.cursor",
      rel: INIT_FILES.cursorHooks,
      abs: at(INIT_FILES.cursorHooks),
      wired: flatWired(["preToolUse", "beforeShellExecution"]),
      extra: cursorFailClosed,
    },
    {
      id: "hook.windsurf",
      rel: windsurfRel,
      abs: at(windsurfRel),
      wired: flatWired(["pre_write_code", "pre_run_command"]),
      failOpen: windsurfFailOpen(windsurfRel),
    },
    {
      id: "hook.codex",
      rel: INIT_FILES.codexHooks,
      abs: at(INIT_FILES.codexHooks),
      wired: nestedWired("PreToolUse"),
      failOpen: nestedFailOpen(
        "codex",
        INIT_FILES.codexHooks,
        "PreToolUse",
        "Codex documents no fail-closed option — only exit 2 or a deny document blocks; a gate that times out (default 600 s) or crashes is reported as a hook failure and the tool call continues",
      ),
      post: postCheck(
        "codex",
        INIT_FILES.codexHooks,
        "PostToolUse",
        isAxiomPostEntry,
        nestedWired("PreToolUse"),
      ),
    },
    {
      id: "hook.gemini",
      rel: INIT_FILES.geminiSettings,
      abs: at(INIT_FILES.geminiSettings),
      wired: nestedWired("BeforeTool"),
      failOpen: nestedFailOpen(
        "gemini",
        INIT_FILES.geminiSettings,
        "BeforeTool",
        "Gemini CLI treats a non-zero exit other than 2 as a warning and non-JSON stdout as allow; there is no fail-closed option (timeout default 60000 ms)",
      ),
    },
    {
      id: "hook.junie",
      rel: "~/.junie/config.json",
      abs: path.join(home, ".junie", "config.json"),
      wired: nestedWired("PreToolUse"),
      failOpen: nestedFailOpen(
        "junie",
        "~/.junie/config.json",
        "PreToolUse",
        "Junie force-kills a timed-out hook and continues, logs other non-zero exits as warnings and proceeds; blockOnError exists for Stop hooks only",
      ),
    },
  ];
}

async function checkClineHooks(root: string, platform: NodeJS.Platform): Promise<DoctorCheck[]> {
  const out: DoctorCheck[] = [];
  for (const rel of [INIT_FILES.clineHook, INIT_FILES.clineHookPs1]) {
    const abs = path.join(root, rel);
    let text: string;
    try {
      text = await readFile(abs, "utf8");
    } catch {
      continue;
    }
    if (!GATE_COMMAND_RE.test(text) || NPX_RE.test(text)) {
      out.push(
        check(
          "hook.cline",
          "warn",
          `${rel} does not run \`axiom gate --stdin --format cline\` (npx does not count)`,
          "axiom init --harness cline --force",
        ),
      );
      continue;
    }
    if (!text.includes('"cancel":true')) {
      out.push(
        check(
          "hook.cline",
          "warn",
          `${rel} prints no cancel document when the gate cannot run — Cline ignores exit codes and lets the tool run`,
          "axiom init --harness cline --force",
        ),
      );
      continue;
    }
    if (rel === INIT_FILES.clineHook && platform !== "win32") {
      const mode = (await stat(abs)).mode;
      if ((mode & 0o111) === 0) {
        out.push(check("hook.cline", "warn", `${rel} is not executable`, `chmod 0755 ${rel}`));
        continue;
      }
    }
    out.push(check("hook.cline", "ok", `${rel} runs the axiom gate`));
  }
  return out;
}

async function checkHooks(
  root: string,
  home: string,
  platform: NodeJS.Platform,
  bin: Bin,
): Promise<DoctorCheck[]> {
  const out: DoctorCheck[] = [];
  for (const f of await hookFiles(root, home)) {
    const r = await readJsonFile(f.abs);
    if (r === undefined) continue;
    if (r.error !== undefined) {
      out.push(
        check(f.id, "fail", `${f.rel}: ${r.error}`, "fix the JSON or re-run `axiom init --force`"),
      );
    } else if (f.wired(r.doc)) {
      if (f.id === "hook.copilot" && copilotHookExecOnly(r.doc)) {
        out.push(
          check(
            f.id,
            "fail",
            `${f.rel} runs the gate only via exec/args — Copilot CLI honours that, VS Code ignores the entry and never runs the gate`,
            "axiom init (2.5.2+ migrates it) or add command/bash/powershell fields",
          ),
        );
        continue;
      }
      out.push(check(f.id, "ok", `${f.rel} runs the axiom gate`));
      const extra = f.extra?.(r.doc);
      if (extra !== undefined) out.push(extra);
      const fo = f.failOpen?.(r.doc);
      if (fo !== undefined) out.push(fo);
      if (f.post !== undefined) out.push(f.post(r.doc, bin));
    } else if (f.id !== "hook.junie" || (await isDirectory(path.join(root, ".junie")))) {
      out.push(
        check(
          f.id,
          "warn",
          `${f.rel} has no axiom gate entry (npx entries do not count: they time out)`,
          f.id === "hook.claude"
            ? `add ${JSON.stringify(CLAUDE_HOOK_ENTRY)} to hooks.PreToolUse`
            : "axiom init --force",
        ),
      );
    }
  }
  out.push(...(await checkClineHooks(root, platform)));
  const wired = await checkWiredHook(root, platform);
  if (wired !== undefined) out.push(wired);
  if (out.length === 0) {
    out.push(
      check("hook", "warn", "no PreToolUse hook config found for any harness", "axiom init"),
    );
  }
  const mcp = await readJsonFile(path.join(root, INIT_FILES.mcp));
  if (mcp !== undefined) {
    if (mcp.error !== undefined) {
      out.push(check("mcp.vscode", "warn", `${INIT_FILES.mcp}: ${mcp.error}`));
    } else {
      const has =
        isRecord(mcp.doc) && isRecord(mcp.doc.servers) && mcp.doc.servers.axiom !== undefined;
      if (!has) {
        out.push(
          check("mcp.vscode", "warn", `${INIT_FILES.mcp} has no servers.axiom`, "axiom init"),
        );
      } else {
        // A3-2/DX-3: `axiom init` used to pin `@codai/axiom-mcp@2`, i.e. the unsupported 2.x server
        // that cannot read a 3.0+ plan or profile. Say which major the entry actually resolves.
        const entry = (mcp.doc as { servers: { axiom: unknown } }).servers.axiom;
        const spec =
          isRecord(entry) && Array.isArray(entry.args)
            ? entry.args.find((a): a is string => typeof a === "string" && AXIOM_PKG_RE.test(a))
            : undefined;
        const pinned = spec === undefined ? undefined : axiomMcpSpecMajor(spec);
        if (pinned !== undefined && Number(pinned) < Number(AXIOM_MCP_MAJOR)) {
          out.push(
            check(
              "mcp.vscode",
              "fail",
              `${INIT_FILES.mcp} runs ${spec} (major ${pinned}); this build is ${AXIOM_MCP_MAJOR}.x`,
              "axiom init --upgrade",
            ),
          );
        } else if (pinned !== undefined && pinned !== AXIOM_MCP_MAJOR) {
          out.push(
            check(
              "mcp.vscode",
              "warn",
              `${INIT_FILES.mcp} runs ${spec} (major ${pinned}); this build is ${AXIOM_MCP_MAJOR}.x`,
            ),
          );
        } else {
          out.push(check("mcp.vscode", "ok", `${INIT_FILES.mcp} declares servers.axiom`));
        }
      }
    }
  }
  return out;
}

/** Hook documents that can carry a PreToolUse gate command (kept in step with INIT_FILES). */
const WIRED_HOOK_FILES = [
  INIT_FILES.copilotHook,
  INIT_FILES.claudeSettings,
  INIT_FILES.cursorHooks,
  INIT_FILES.devinHooks,
  INIT_FILES.windsurfHooks,
  INIT_FILES.codexHooks,
  INIT_FILES.geminiSettings,
] as const;

/**
 * S-1413: resolve the program of every gate command the hook documents DECLARE. Looking at the
 * wiring is not enough — `setup init --daemon` used to write a bare `axiom-hook`, which npm never
 * puts on PATH, so every PreToolUse call failed while every other check stayed green (A3-3). A
 * command whose program cannot be resolved is a fail, with the command in the message.
 *
 * S-1427: only the commands THAT platform's harness would run are judged. One entry spells the
 * call three ways (`command`, `bash`, `powershell`) and the `powershell` one names the `axiom.cmd`
 * cmd-shim, which `npm i -g` creates on Windows only — resolving it on Linux/macOS failed a
 * correct install while the command the harness actually runs resolved fine (`commandKeyRunsOn`).
 */
async function checkWiredHook(
  root: string,
  platform: NodeJS.Platform,
): Promise<DoctorCheck | undefined> {
  const missing: string[] = [];
  let resolved: string | undefined;
  for (const rel of WIRED_HOOK_FILES) {
    const r = await readJsonFile(path.join(root, rel));
    if (r?.doc === undefined) continue;
    for (const command of gateCommandsOf(r.doc, platform)) {
      const program = hookArgvOf(command)[0];
      if (program === undefined) continue;
      const found = await resolveHookProgram(program);
      if (found === undefined) missing.push(`${rel}: ${command}`);
      else resolved ??= `${program} -> ${found}`;
    }
  }
  if (missing.length > 0) {
    return fixable(
      "hook.bin",
      "fail",
      `${missing.length} wired gate command(s) cannot run: ${missing.join("; ")} - every tool call fails or is allowed unchecked`,
      "axiom setup init --force",
      "axiom setup init --force",
    );
  }
  // Nothing wired: the caller's "no PreToolUse hook config found" warning covers it.
  if (resolved === undefined) return undefined;
  return check("hook.bin", "ok", `wired gate command resolves (${resolved})`);
}

async function isDirectory(abs: string): Promise<boolean> {
  return stat(abs).then(
    (s) => s.isDirectory(),
    () => false,
  );
}

function isInside(root: string, served: string, platform: NodeJS.Platform): boolean {
  const norm = (p: string) => {
    const r = path.resolve(p);
    return platform === "win32" ? r.toLowerCase() : r;
  };
  const rel = path.relative(norm(served), norm(root));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

async function checkDaemon(
  root: string,
  home: string,
  platform: NodeJS.Platform,
  fetchHealth: HealthFetcher,
): Promise<DoctorCheck> {
  const state = await readDaemonState(home);
  if (state === undefined) {
    if (platform !== "win32") {
      const st = await stat(path.join(home, ".axiom", "daemon.json")).catch(() => undefined);
      if (st !== undefined && (st.mode & 0o077) !== 0) {
        return check(
          "daemon",
          "warn",
          "~/.axiom/daemon.json is readable by group/other: clients ignore it (its key would be public) and every hook runs in-process",
          "chmod 600 ~/.axiom/daemon.json, or restart the daemon (it rewrites the file 0600)",
        );
      }
    }
    return check("daemon", "ok", "no resident daemon (hooks run in-process)");
  }
  const where = `${state.host}:${state.port}`;
  if (state.protocol < DAEMON_PROTOCOL || state.key === undefined) {
    return check(
      "daemon",
      "warn",
      `daemon.json names a protocol ${state.protocol}${state.key === undefined ? " keyless" : ""} daemon (pid ${state.pid} at ${where}): current clients ignore it and every hook runs in-process`,
      `restart the daemon (protocol ${DAEMON_PROTOCOL}): axiom serve --hook --root <dir>`,
    );
  }
  let res: { status: number; body: unknown };
  try {
    res = await fetchHealth(state);
  } catch (err) {
    return check(
      "daemon",
      "warn",
      `stale daemon.json: pid ${state.pid} at ${where} is unreachable (${(err as Error).message})`,
      "restart with `axiom serve --hook --root <dir>` or delete ~/.axiom/daemon.json",
    );
  }
  if (res.status !== 200) {
    return check(
      "daemon",
      "warn",
      `daemon at ${where} answered ${res.status} to ${HEALTH_PATH}`,
      res.status === 401 ? "the token in daemon.json does not match the running daemon" : undefined,
    );
  }
  const body = isRecord(res.body) ? res.body : {};
  const roots = Array.isArray(body.roots)
    ? body.roots.filter((r): r is string => typeof r === "string")
    : state.roots;
  const pid = typeof body.pid === "number" ? body.pid : state.pid;
  // `root` is a realpath (/var → /private/var, RUNNER~1 expanded); compare like with like.
  const servedReal = await Promise.all(
    roots.map((r) => realDir(path.resolve(r), "ERR_ROOT_NOT_DIR").catch(() => r)),
  );
  if (!servedReal.some((r) => isInside(root, r, platform))) {
    return check(
      "daemon",
      "warn",
      `daemon pid ${pid} at ${where} does not serve this root (roots: ${roots.join(", ") || "none"}) — hooks here fall back to in-process`,
      `restart with \`axiom serve --hook --root ${path.dirname(root)}\``,
    );
  }
  return check("daemon", "ok", `daemon pid ${pid} at ${where} serves ${roots.join(", ")}`);
}

/** Gate profile keys newer than 2.4 and the first version whose strict schema knows each. */
export const VERSIONED_KEYS: ReadonlyArray<readonly [string, string]> = [
  ["steer", STEER_MIN_VERSION],
  ["steerGlobs", STEER_MIN_VERSION],
  ["record", STEER_MIN_VERSION],
  ["ask", ASK_MIN_VERSION],
  ["mode", ASK_MIN_VERSION],
  ["hard", ASK_MIN_VERSION],
  ["override", ASK_MIN_VERSION],
  ["outside", ASK_MIN_VERSION],
  ["version", "3.0.0"],
];

/** Keys of a gate profile document that need a newer bin, and the highest version they need. */
export function profileVersionNeeds(doc: unknown): { used: string[]; need?: string } {
  if (!isRecord(doc)) return { used: [] };
  const usedKeys = VERSIONED_KEYS.filter(([k]) => doc[k] !== undefined);
  if (usedKeys.length === 0) return { used: [] };
  return {
    used: usedKeys.map(([k]) => k),
    need: usedKeys.map(([, v]) => v).reduce((a, b) => (compareVersions(a, b) >= 0 ? a : b)),
  };
}

async function checkSteerCompat(root: string, bin: Bin): Promise<DoctorCheck | undefined> {
  const gp = await readJsonFile(path.join(root, INIT_FILES.gateProfile));
  if (gp === undefined || !isRecord(gp.doc)) return undefined;
  const { used, need } = profileVersionNeeds(gp.doc);
  if (need === undefined) return undefined;
  if (bin?.version === undefined) return undefined;
  if (compareVersions(bin.version, need) >= 0) {
    return check(
      "bin.profile",
      "ok",
      `global axiom ${bin.version} understands ${used.join(", ")} in ${INIT_FILES.gateProfile}`,
    );
  }
  return check(
    "bin.profile",
    "fail",
    `${INIT_FILES.gateProfile} uses ${used.join(", ")} but the global axiom is ${bin.version} (< ${need}): its strict profile schema rejects unknown keys and the gate denies EVERY write`,
    "npm install -g @codai/axiom-mcp@latest",
  );
}

function hookLogCheck(s: HookLogStats): DoctorCheck {
  const base = `${s.runs} axiom gate runs in the VS Code hook log: p50 ${s.p50} ms, p95 ${s.p95} ms, ${s.denies} denies, ${s.timeouts} timeouts`;
  if (s.nonBlockingErrors > 0) {
    return check(
      "hook.log.vscode",
      "warn",
      `${s.nonBlockingErrors} axiom gate runs ended NonBlockingError — VS Code treated them as non-blocking (exit ≠ 0/2 or invalid JSON); a deny there did not block (${base})`,
      "axiom ≥ 2.4.1; hook must call the global bin directly",
    );
  }
  if (s.p95 > HOOK_LOG_P95_WARN_MS) {
    return check(
      "hook.log.vscode",
      "warn",
      `${base} — p95 above ${HOOK_LOG_P95_WARN_MS} ms risks the hook timeout`,
      "consider `axiom init --daemon` (resident gate) or check machine load",
    );
  }
  return check("hook.log.vscode", "ok", base);
}

/** Hooks fire for this workspace, yet the axiom gate is not among them → it is not wired. */
const GATE_SILENT_MIN_RUNS = 20;

async function checkHookLog(
  opts: DoctorOptions,
  root: string,
  copilotWired: boolean,
): Promise<{ check?: DoctorCheck; p95?: number }> {
  const files =
    opts.hookLogs ??
    (await findHookLogs({
      ...(opts.home === undefined ? {} : { home: opts.home }),
      ...(opts.appData === undefined ? {} : { appData: opts.appData }),
      ...(opts.platform === undefined ? {} : { platform: opts.platform }),
    }));
  if (files.length === 0) return {};
  const stats = await readHookLogStats(files, root);
  if (stats.runs > 0) return { check: hookLogCheck(stats), p95: stats.p95 };
  if (copilotWired && stats.preToolUseRuns >= GATE_SILENT_MIN_RUNS) {
    return {
      check: check(
        "hook.log.vscode",
        "fail",
        `${stats.preToolUseRuns} PreToolUse hook runs for this workspace in the newest VS Code log session, 0 of them the axiom gate — VS Code is not running ${INIT_FILES.copilotHook}`,
        "axiom init (2.5.2+ writes command/bash/powershell), trust the workspace, then Developer: Reload Window",
      ),
    };
  }
  return {};
}

interface LatencyContext {
  /** gate.profile already failed: a denied benign write is that failure, not a glob problem. */
  profileFailed: boolean;
  /** Hook timeout in ms; `timeoutSource` undefined = assumed default. */
  timeoutMs: number;
  timeoutSource?: string;
}

async function checkLatency(
  opts: DoctorOptions,
  ctx: LatencyContext,
): Promise<{ check: DoctorCheck; p95?: number }> {
  const probe =
    opts.probe ?? (opts.gateCommand === undefined ? undefined : spawnGateProbe(opts.gateCommand));
  if (probe === undefined) {
    return {
      check: check("gate.latency", "warn", "cannot locate this CLI's entry; latency not measured"),
    };
  }
  const payload = JSON.stringify({
    hook_event_name: "PreToolUse",
    tool_name: "Write",
    tool_input: { file_path: "axiom-doctor-probe.txt", content: "probe\n" },
    cwd: opts.root,
  });
  const samples: number[] = [];
  const exits = new Set<number>();
  let denied = false;
  try {
    for (let i = 0; i < GATE_PROBE_RUNS; i++) {
      const r = await probe(opts.root, payload);
      samples.push(r.ms);
      exits.add(r.exit);
      if (r.denied === true) denied = true;
    }
  } catch (err) {
    return {
      check: check("gate.latency", "fail", `gate probe did not run: ${(err as Error).message}`),
    };
  }
  const p = Math.round(p95(samples));
  const where = ctx.timeoutSource === undefined ? "assumed" : `from ${ctx.timeoutSource}`;
  const msg = `gate --stdin p95 ${p} ms over ${GATE_PROBE_RUNS} runs (hook timeout ${ctx.timeoutMs} ms, ${where})`;
  // 80 % of the real timeout, capped by the absolute budget (cold starts under load).
  const failAt = Math.min(GATE_P95_FAIL_MS, Math.round(ctx.timeoutMs * 0.8));
  if (p > failAt) {
    return {
      check: check(
        "gate.latency",
        "fail",
        msg,
        "the harness will kill the hook and fail OPEN; check machine load / antivirus on node",
      ),
      p95: p,
    };
  }
  if (denied || !exits.has(0)) {
    if (ctx.profileFailed) {
      return {
        check: check(
          "gate.latency",
          "ok",
          `${msg}; benign-write check skipped (gate.profile is invalid, see above)`,
        ),
        p95: p,
      };
    }
    return {
      check: check(
        "gate.latency",
        "warn",
        `${msg}; a benign Write was denied (exit ${[...exits].join(",")}${denied ? ", deny JSON" : ""})`,
        "check .axiom/gate-profile.json deny/allow globs",
      ),
      p95: p,
    };
  }
  return { check: check("gate.latency", "ok", msg), p95: p };
}

/**
 * `failopen.copilot` is a fact about the harness, not a fault: it stays a warning only when the
 * measured gate p95 (probe or VS Code log, whichever is worse) exceeds half the hook timeout.
 */
function rateCopilotFailOpen(
  c: DoctorCheck,
  p95Ms: number | undefined,
  timeoutMs: number,
): DoctorCheck {
  if (p95Ms === undefined) return c;
  const limit = Math.round(timeoutMs * FAILOPEN_WARN_SHARE);
  if (p95Ms > limit) {
    return check(
      c.id,
      "warn",
      `${c.message}; gate p95 ${p95Ms} ms is above 50% of the hook timeout ${timeoutMs} ms`,
      c.hint,
    );
  }
  return check(
    c.id,
    "ok",
    `info: ${INIT_FILES.copilotHook}: Copilot harnesses fail open on a hook timeout (no fail-closed knob); gate p95 ${p95Ms} ms is within 50% of the hook timeout ${timeoutMs} ms`,
  );
}

/** `where node` / `which node` without a shell. */
export function defaultNodeLocator(): NodeLocator {
  return () =>
    new Promise((resolve) => {
      execFile(
        process.platform === "win32" ? "where" : "which",
        ["node"],
        { timeout: 5000, windowsHide: true },
        (err, stdout) => {
          if (err !== null) {
            resolve(undefined);
            return;
          }
          resolve(
            String(stdout)
              .split(/\r?\n/)
              .map((l) => l.trim())
              .find((l) => l !== ""),
          );
        },
      );
    });
}

/** A hook command that runs the gate through the npm shim (`axiom`, `axiom.cmd`), not `axiom-hook`. */
export const SHIM_GATE_RE = /(?<![-\w])axiom(?:\.cmd|\.ps1)?\s+gate\b/;

const SHIM_HOOK_FILES = [
  INIT_FILES.copilotHook,
  INIT_FILES.claudeSettings,
  INIT_FILES.cursorHooks,
  INIT_FILES.devinHooks,
  INIT_FILES.windsurfHooks,
  INIT_FILES.codexHooks,
  INIT_FILES.geminiSettings,
  INIT_FILES.clineHook,
  INIT_FILES.clineHookPs1,
] as const;

/**
 * The npm shim (`axiom.cmd`, the POSIX `#!/usr/bin/env node` link) needs `node` on the PATH the
 * harness gives the hook; a native exe (single executable) does not.
 */
async function checkNodeOnPath(
  root: string,
  bin: Bin,
  locateNode: NodeLocator,
): Promise<DoctorCheck | undefined> {
  let shimFile: string | undefined;
  for (const rel of SHIM_HOOK_FILES) {
    const text = await readFile(path.join(root, rel), "utf8").catch(() => undefined);
    if (text !== undefined && SHIM_GATE_RE.test(text) && !NPX_RE.test(text)) {
      shimFile = rel;
      break;
    }
  }
  if (shimFile === undefined || bin === undefined) return undefined;
  if (/\.exe$/i.test(bin.path)) {
    return check("node.onPath", "ok", `global axiom is a native executable (${bin.path})`);
  }
  const node = await locateNode();
  if (node !== undefined) return check("node.onPath", "ok", `node at ${node}`);
  return check(
    "node.onPath",
    "fail",
    `${shimFile} runs the gate through the npm shim ${bin.path}, but node is not on PATH: the hook cannot start and the harness fails open`,
    "add node to the PATH the editor/agent inherits, or install the native client (axiom init --daemon)",
  );
}

async function hookTimeout(root: string): Promise<{ ms: number; source?: string }> {
  const r = await readJsonFile(path.join(root, INIT_FILES.copilotHook));
  const ms = r?.doc === undefined ? undefined : copilotHookTimeoutMs(r.doc);
  return ms === undefined ? { ms: GATE_HOOK_TIMEOUT_MS } : { ms, source: INIT_FILES.copilotHook };
}

async function checkProfiles(root: string): Promise<DoctorCheck[]> {
  const dir = path.join(root, ".axiom", "profiles");
  let names: string[];
  try {
    names = (await readdir(dir)).filter((f) => f.endsWith(".json"));
  } catch {
    names = [];
  }
  const out: DoctorCheck[] = [];
  if (names.length === 0) {
    out.push(
      check(
        "profile",
        "warn",
        "no .axiom/profiles/*.json — builtin `default` applies",
        "axiom init",
      ),
    );
  }
  for (const f of names.sort()) {
    const name = f.slice(0, -".json".length);
    try {
      const p = await loadProfile(name, { searchDirs: [dir] });
      out.push(check(`profile.${name}`, "ok", `${name}: ${p.checks.length} checks`));
    } catch (err) {
      const code = (err as { code?: string }).code ?? "ERR_INTERNAL";
      out.push(
        check(
          `profile.${name}`,
          "fail",
          `${f}: ${code} ${(err as Error).message}`,
          "fix the profile",
        ),
      );
    }
  }
  const gp = await readJsonFile(path.join(root, INIT_FILES.gateProfile));
  if (gp !== undefined) {
    const parsed = gp.error === undefined ? GateProfileSchema.safeParse(gp.doc) : undefined;
    if (parsed?.success === true) {
      out.push(check("gate.profile", "ok", `${INIT_FILES.gateProfile} valid`));
    } else {
      out.push(
        check(
          "gate.profile",
          "fail",
          `${INIT_FILES.gateProfile} invalid — the gate denies every write (fail-closed)`,
          "fix the file or re-run `axiom init --force`",
        ),
      );
    }
  }
  return out;
}

async function checkGitignore(root: string): Promise<DoctorCheck> {
  let text = "";
  try {
    text = await readFile(path.join(root, ".gitignore"), "utf8");
  } catch {
    // absent → not covered
  }
  const lines = new Set(text.split(/\r?\n/).map((l) => l.trim()));
  const covered = [".axiom", ".axiom/", ".axiom/*", ".axiom/**", "/.axiom", "/.axiom/"].some((l) =>
    lines.has(l),
  );
  return covered
    ? check("gitignore", "ok", ".gitignore covers .axiom/")
    : check(
        "gitignore",
        "warn",
        ".gitignore does not ignore .axiom/ (journal, CAS, backups would be committed)",
        `append: ${GITIGNORE_LINES.join(" ")}`,
      );
}

// ---- `doctor --fix` (S-1414) ------------------------------------------------------------------

/**
 * What one allow-listed remedy did, so `--fix` can report before -> after. A remedy never invents
 * a command: it runs exactly the one the check it repairs already recommends.
 */
export interface FixOutcome {
  /** The check this remedy repairs (`bin` | `hook.bin`). */
  id: string;
  /** The exact command/action (the planned one, when the remedy was refused). */
  command: string;
  /** `ran` executed and the check was re-run; `refused` never executed; `failed` executed non-zero. */
  result: "ran" | "refused" | "failed";
  /** The check's status before the remedy. */
  before: CheckStatus;
  /** The check's status after re-running it; absent when nothing ran. */
  after?: CheckStatus;
  /** Why it was refused/failed, or why the check is still not `ok`. */
  reason?: string;
}

/** Runs one remedy as an argv array (never a shell). Test seam for `doctor-fix.test.ts`. */
export type FixCommandRunner = (argv: readonly string[]) => Promise<{ exit: number }>;

/** Budget for `npm install -g` (a cold registry round trip on a slow link). */
export const FIX_INSTALL_TIMEOUT_MS = 300_000;

const NPM_PKG = "@codai/axiom-mcp";

/**
 * The deterministic fix order: the global bin FIRST (the wired gate calls `axiom`, so the wiring
 * fix needs a resolvable bin), then the repo wiring. The set is closed - only these ids exist.
 */
const FIX_IDS = ["bin", "hook.bin"] as const;
type FixId = (typeof FIX_IDS)[number];

interface FixContext {
  opts: DoctorOptions;
  root: string;
  version: string;
  env: NodeJS.ProcessEnv;
  log: (line: string) => void;
  run: FixCommandRunner;
}

const noLog = (): void => undefined;

/** `npm install -g @codai/axiom-mcp@<version>` — the `bin` remedy, pinned to this CLI. */
function installArgv(version: string): string[] {
  return ["npm", "install", "-g", `${NPM_PKG}@${version}`];
}

/**
 * Windows cannot `execFile` a `.cmd`/`.bat` shim (no shell is in play), so `cmd.exe` is spawned
 * with a constant argv array instead — the same rule the OpenCode plugin's `gateArgv` follows.
 * `cmd.exe` is named by its ABSOLUTE path: a hook (or a test) may run with a PATH that holds only
 * the npm shim, and libuv resolves a bare `cmd.exe` through PATH (`spawn cmd.exe ENOENT`).
 */
function spawnArgv(program: string, args: readonly string[]): string[] {
  if (process.platform === "win32" && /\.(cmd|bat)$/i.test(program)) {
    const root = process.env.SystemRoot ?? process.env.windir ?? "C:\\Windows";
    return [path.join(root, "System32", "cmd.exe"), "/d", "/s", "/c", program, ...args];
  }
  return [program, ...args];
}

function defaultFixCommandRunner(): FixCommandRunner {
  return (argv) =>
    new Promise((resolve, reject) => {
      const [file, ...args] = argv;
      if (file === undefined) {
        reject(new Error("empty fix command"));
        return;
      }
      execFile(
        file,
        args,
        { timeout: FIX_INSTALL_TIMEOUT_MS, windowsHide: true, maxBuffer: 1 << 20 },
        (err) => {
          if (err === null) {
            resolve({ exit: 0 });
            return;
          }
          const code = (err as NodeJS.ErrnoException).code;
          // `code` is a number for a non-zero exit, a string ("ENOENT") when it never started.
          if (typeof code === "number") resolve({ exit: code });
          else reject(err);
        },
      );
    });
}

/** Re-run ONE check after its remedy, so the report reads before -> after. */
async function recomputeCheck(id: FixId, ctx: FixContext): Promise<DoctorCheck> {
  if (id === "bin") {
    const bin = await (ctx.opts.locateBin ?? defaultBinLocator())();
    return checkBin(ctx.opts, bin);
  }
  return (
    (await checkWiredHook(ctx.root, ctx.opts.platform ?? process.platform)) ??
    check("hook.bin", "ok", "no wired gate command to resolve")
  );
}

/** A remedy's outcome plus the re-checked check that replaces it in the report. */
interface FixStepResult {
  outcome: FixOutcome;
  /** The check after re-running it; absent when nothing ran. */
  recheck?: DoctorCheck;
}

/** `bin`: (re)install the global CLI at the version this process runs. */
async function fixBin(ctx: FixContext, before: DoctorCheck): Promise<FixStepResult> {
  const argv = installArgv(ctx.version);
  const command = argv.join(" ");
  const base: Pick<FixOutcome, "id" | "command" | "before"> = {
    id: "bin",
    command,
    before: before.status,
  };
  // Refuse BEFORE running anything when the environment cannot carry it out.
  const npm = await resolveHookProgram("npm", ctx.env);
  if (npm === undefined) {
    ctx.log(`fix: refused ${command} - npm is not on PATH`);
    return {
      outcome: {
        ...base,
        result: "refused",
        reason: `npm is not on PATH; run it yourself: ${command}`,
      },
    };
  }
  const full = spawnArgv(npm, argv.slice(1));
  ctx.log(`fix: running ${full.join(" ")}`);
  let exit: number;
  try {
    exit = (await ctx.run(full)).exit;
  } catch (err) {
    ctx.log(`fix: could not start ${full[0]} - ${(err as Error).message}`);
    return {
      outcome: {
        ...base,
        result: "failed",
        reason: `could not start ${full[0]}: ${(err as Error).message}`,
      },
    };
  }
  if (exit !== 0) {
    ctx.log(`fix: ${command} exited ${exit}`);
    return { outcome: { ...base, result: "failed", reason: `${command} exited ${exit}` } };
  }
  const after = await recomputeCheck("bin", ctx);
  ctx.log(`fix: bin ${before.status} -> ${after.status} (${after.message})`);
  return {
    outcome: {
      ...base,
      result: "ran",
      after: after.status,
      ...(after.status === "ok" ? {} : { reason: after.message }),
    },
    recheck: after,
  };
}

/** `hook.bin`: re-run the repo wiring IN PROCESS (the `setup init --force` path), never a shell. */
async function fixHookBin(ctx: FixContext, before: DoctorCheck): Promise<FixStepResult> {
  const command = `axiom setup init --root ${ctx.root} --force`;
  const base: Pick<FixOutcome, "id" | "command" | "before"> = {
    id: "hook.bin",
    command,
    before: before.status,
  };
  ctx.log(`fix: running ${command}`);
  try {
    const { runInit } = await import("./init.js");
    await runInit({ root: ctx.root, force: true });
  } catch (err) {
    ctx.log(`fix: ${command} failed - ${(err as Error).message}`);
    return { outcome: { ...base, result: "failed", reason: (err as Error).message } };
  }
  const after = await recomputeCheck("hook.bin", ctx);
  ctx.log(`fix: hook.bin ${before.status} -> ${after.status} (${after.message})`);
  return {
    outcome: {
      ...base,
      result: "ran",
      after: after.status,
      ...(after.status === "ok" ? {} : { reason: after.message }),
    },
    recheck: after,
  };
}

/**
 * Run the allow-listed remedies for the `fixable` checks: at most ONCE each, in `FIX_IDS` order.
 * Reached only when `opts.fix === true` (set by `cmdDoctor` from `--fix`), so a read-only run
 * cannot spawn, write or hit the network.
 */
async function applyFixes(
  opts: DoctorOptions,
  root: string,
  checks: DoctorCheck[],
): Promise<FixOutcome[]> {
  const ctx: FixContext = {
    opts,
    root,
    version: opts.version,
    env: process.env,
    log: opts.fixLog ?? noLog,
    run: opts.runFixCommand ?? defaultFixCommandRunner(),
  };
  const outcomes: FixOutcome[] = [];
  for (const id of FIX_IDS) {
    const i = checks.findIndex((c) => c.id === id && c.fixable === true);
    if (i === -1) continue;
    const before = checks[i];
    if (before === undefined) continue;
    const step = id === "bin" ? await fixBin(ctx, before) : await fixHookBin(ctx, before);
    if (step.recheck !== undefined) checks[i] = step.recheck;
    outcomes.push(step.outcome);
  }
  return outcomes;
}

export async function runDoctor(opts: DoctorOptions): Promise<DoctorResult> {
  const checks: DoctorCheck[] = [];
  const st = await stat(opts.root).catch(() => undefined);
  if (st === undefined || !st.isDirectory()) {
    checks.push(check("root", "fail", `${opts.root} is not a directory`, "pass --root <dir>"));
    return { root: opts.root, ok: false, checks };
  }
  // Canonical root, same as init/apply (CI: /var → /private/var, Windows 8.3 short names).
  const root = await realDir(path.resolve(opts.root), "ERR_ROOT_NOT_DIR");
  checks.push(check("root", "ok", root));
  const home = opts.home ?? homedir();
  const platform = opts.platform ?? process.platform;
  const bin = await (opts.locateBin ?? defaultBinLocator())();
  checks.push(checkBin(opts, bin));
  const steer = await checkSteerCompat(root, bin);
  if (steer !== undefined) checks.push(steer);
  const hookChecks = await checkHooks(root, home, platform, bin);
  checks.push(...hookChecks);
  const copilotWired = hookChecks.some((c) => c.id === "hook.copilot");
  const hookLog = await checkHookLog(opts, root, copilotWired);
  if (hookLog.check !== undefined) checks.push(hookLog.check);
  const nodeCheck = await checkNodeOnPath(root, bin, opts.locateNode ?? defaultNodeLocator());
  if (nodeCheck !== undefined) checks.push(nodeCheck);
  checks.push(await checkDaemon(root, home, platform, opts.healthFetch ?? defaultHealthFetch()));

  const lock = await lockStatus(root);
  if (!lock.held) checks.push(check("lock", "ok", "lock free"));
  else if (lock.holder?.stale === true) {
    checks.push(
      check(
        "lock",
        "warn",
        `stale lock held by pid ${lock.holder.pid}${lock.holder.host === undefined ? "" : `@${lock.holder.host}`}`,
        "the next apply reclaims a stale lock; `axiom status` shows the holder",
      ),
    );
  } else {
    checks.push(
      check("lock", "ok", `lock held by live pid ${lock.holder?.pid ?? "?"} (apply in progress)`),
    );
  }

  const js = await journalStatus(root);
  if (js.interrupted.length > 0) {
    checks.push(
      check(
        "journal",
        "fail",
        `${js.interrupted.length} interrupted journal(s): ${js.interrupted.map((j) => `${j.manifestDigest} (${j.phase})`).join(", ")}`,
        `axiom rollback ${js.interrupted[0]?.manifestDigest ?? "<digest>"} --root ${root} (the next apply also recovers automatically)`,
      ),
    );
  } else if (js.corrupt.length > 0) {
    checks.push(
      check(
        "journal",
        "fail",
        `corrupt journal file(s): ${js.corrupt.join(", ")}`,
        "inspect .axiom/journal/ (skill debug-apply-journal)",
      ),
    );
  } else {
    checks.push(check("journal", "ok", "no interrupted journals"));
  }

  const chain = await verifyChain(root);
  checks.push(
    chain.ok
      ? check("chain", "ok", `journal chain ok (${chain.entries} entries)`)
      : check(
          "chain",
          "fail",
          `ERR_JOURNAL_CHAIN at #${chain.firstBad?.seq} (${chain.firstBad?.reason})`,
          `axiom verify --journal --root ${root}`,
        ),
  );

  checks.push(...(await checkProfiles(root)));
  checks.push(await checkGitignore(root));
  checks.push(await checkSpecTools());
  // S-1206: hooks that auto-answer MCP elicitation defeat the human-only confirm step.
  // Dynamic: elicit-audit imports stripJsonc from this module.
  const { auditElicitationHooks } = await import("./elicit-audit.js");
  checks.push(...(await auditElicitationHooks(root, home)));
  const timeout = await hookTimeout(root);
  const latency = await checkLatency(opts, {
    profileFailed: checks.some((c) => c.id === "gate.profile" && c.status === "fail"),
    timeoutMs: timeout.ms,
    ...(timeout.source === undefined ? {} : { timeoutSource: timeout.source }),
  });
  checks.push(latency.check);
  const fo = checks.findIndex((c) => c.id === "failopen.copilot");
  const worst = [latency.p95, hookLog.p95].filter((x): x is number => x !== undefined);
  const existing = checks[fo];
  if (existing !== undefined) {
    checks[fo] = rateCopilotFailOpen(
      existing,
      worst.length === 0 ? undefined : Math.max(...worst),
      timeout.ms,
    );
  }
  if (opts.fix === true) {
    const fixes = await applyFixes(opts, root, checks);
    if (fixes.length > 0) {
      // A refused/failed remedy is never a silent no-op: it exits non-zero even when the check it
      // repairs was only a warning (a missing `npm` leaves the user with the broken gate it found).
      const unresolved = fixes.some((f) => f.result !== "ran");
      return { root, ok: !unresolved && !checks.some((c) => c.status === "fail"), checks, fixes };
    }
  }
  return { root, ok: !checks.some((c) => c.status === "fail"), checks };
}
