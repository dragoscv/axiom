/**
 * `axiom init` (S-701): wire a repository for AXIOM in one idempotent step — MCP server entry,
 * PreToolUse hook(s) for the detected harness(es), a repo profile extending `default`, a gate
 * profile and the `.gitignore` lines that keep `.axiom/` state out of git while committing the
 * two policy files. Every write goes through `resolveContained` (no symlink/junction segment, no
 * escape) + `writeAtomic`; an existing file is never overwritten without `force`.
 *
 * v2.6: `--upgrade` (S-1204) edits an existing wiring in place, `--managed --out` (S-1207) writes
 * the enterprise policy layers into a directory, and every harness that has a PostToolUse event
 * AXIOM can act on (Claude Code, Codex, VS Code/Copilot) also gets the post-write check (S-1205).
 */
import { execFile } from "node:child_process";
import { mkdir, readFile, rm, stat } from "node:fs/promises";
import { request } from "node:http";
import * as path from "node:path";
import { resolveContained, unifiedDiff, writeAtomic } from "@codai/axiom-apply";
import { AxiomError, ProfileNameSchema } from "@codai/axiom-schema";
import {
  CLAUDE_HOOK_PATH,
  DAEMON_DEFAULT_HOST,
  DAEMON_DEFAULT_PORT,
  DAEMON_PROTOCOL,
  type DaemonState,
  H_PROTOCOL,
  HEALTH_PATH,
  isLoopbackHost,
  readDaemonState,
} from "./daemon-proto.js";
import { type HookBin, type HookSelfTest, resolveHookBin, selfTestHook } from "./hook-bin.js";
import { OPENCODE_PLUGIN_JS } from "./opencode-plugin.js";
import { realDir } from "./roots.js";
import { PACKAGE_VERSION } from "./version.js";

export const HARNESSES = [
  "copilot",
  "claude",
  "codex",
  "vscode",
  "cursor",
  "windsurf",
  "gemini",
  "junie",
  "cline",
  "kiro",
  "opencode",
] as const;
export type HarnessName = (typeof HARNESSES)[number];
export type HarnessArg = HarnessName | "auto";

export function isHarnessArg(v: string): v is HarnessArg {
  return v === "auto" || (HARNESSES as readonly string[]).includes(v);
}

export type InitAction = "created" | "merged" | "updated" | "skipped";

export interface InitFileResult {
  /** Root-relative POSIX path. */
  path: string;
  action: InitAction;
  /** Why a file was skipped (exists / already configured / unparseable). */
  reason?: string;
}

export interface InitResult {
  root: string;
  harnesses: HarnessName[];
  profile: string;
  files: InitFileResult[];
  notes: string[];
  /**
   * I-19 `--dry-run`: the unified diff (current → new) of every file init WOULD write; nothing
   * was written. Absent on a real run.
   */
  diff?: string;
}

/** Resolves the global `axiom` bin; `undefined` = not on PATH. */
export type BinLocator = () => Promise<{ path: string; version?: string } | undefined>;

/** `GET /v1/health` of a resident daemon; rejects when unreachable. */
export type HealthFetcher = (state: DaemonState) => Promise<{ status: number; body: unknown }>;

export interface InitOptions {
  /** realpath'd root (the only directory init writes under). */
  root: string;
  harness?: HarnessArg;
  profileName?: string;
  force?: boolean;
  /**
   * Wire hooks for the resident gate daemon (`axiom serve --hook`): Claude gets an HTTP hook,
   * every command hook calls the native thin client `axiom-hook` instead of `axiom`.
   */
  daemon?: boolean;
  /**
   * S-1204: upgrade the EXISTING wiring in place (no `--force`): gate profile keys, daemon
   * clients, npx → global bin MCP entries, legacy exec hook, missing PostToolUse entries.
   * Never creates a file that is not there; never removes a user key.
   */
  upgrade?: boolean;
  /** S-1420: user-level install - `root` is the home directory, so no repo profile is written. */
  user?: boolean;
  /** S-1417: the starting posture written into the gate profile (`starter` / `strict` / `shared-clone`). */
  preset?: Preset;
  /** S-1207: write the managed/enterprise policy layers into `out` (never system paths). */
  managed?: { out: string };
  /**
   * I-19: compute every write (create / merge / upgrade / managed) and return it as
   * `InitResult.diff` without touching the filesystem. `files[].action` says what WOULD happen.
   */
  dryRun?: boolean;
  /** Test seam (upgrade): the global bin. Default `defaultBinLocator()`. */
  locateBin?: BinLocator;
  /** Test seam (upgrade): is a resident daemon answering health? Default reads ~/.axiom/daemon.json. */
  daemonRunning?: () => Promise<boolean>;
  /** Test seam: the native hook client (default `resolveHookBin()`); `undefined` = not installed. */
  resolveHookBin?: () => Promise<HookBin | undefined>;
  /** Test seam: the self-test of a resolved client (default the real one, one canned allow run). */
  hookSelfTest?: (bin: HookBin) => Promise<HookSelfTest>;
}

/** Root-relative files `init` owns (doctor reads the same list). */
export const INIT_FILES = {
  mcp: ".vscode/mcp.json",
  copilotHook: ".github/hooks/axiom-gate.json",
  claudeSettings: ".claude/settings.json",
  cursorHooks: ".cursor/hooks.json",
  cursorMcp: ".cursor/mcp.json",
  devinHooks: ".devin/hooks.json",
  windsurfHooks: ".windsurf/hooks.json",
  codexHooks: ".codex/hooks.json",
  codexConfig: ".codex/config.toml",
  geminiSettings: ".gemini/settings.json",
  junieMcp: ".junie/mcp/mcp.json",
  junieGuidelines: ".junie/guidelines.md",
  clineHook: ".clinerules/hooks/PreToolUse",
  clineHookPs1: ".clinerules/hooks/PreToolUse.ps1",
  kiroHook: ".kiro/hooks/axiom-gate.json",
  opencodePlugin: ".opencode/plugins/axiom-gate.js",
  gateProfile: ".axiom/gate-profile.json",
  gitignore: ".gitignore",
} as const;

export const GITIGNORE_LINES = [
  ".axiom/*",
  "!.axiom/profiles/",
  "!.axiom/gate-profile.json",
  "!.axiom/axiom.json",
  "!.axiom/mcp-pins.json",
];

/**
 * Harness files `init` MERGES a gate entry into. `setup off` strips that entry back out and
 * leaves the rest of the file exactly as it was (`unwire`).
 */
export const HOOK_MERGE_FILES = [
  INIT_FILES.copilotHook,
  INIT_FILES.claudeSettings,
  INIT_FILES.cursorHooks,
  INIT_FILES.devinHooks,
  INIT_FILES.windsurfHooks,
  INIT_FILES.codexHooks,
  INIT_FILES.geminiSettings,
] as const;

/** Harness files `init` OWNS outright: they exist only to run AXIOM's gate. */
export const HOOK_OWNED_FILES = [
  INIT_FILES.clineHook,
  INIT_FILES.clineHookPs1,
  INIT_FILES.kiroHook,
  INIT_FILES.opencodePlugin,
] as const;

/** Files `init` merges the AXIOM MCP server entry into. */
export const MCP_MERGE_FILES = [INIT_FILES.mcp, INIT_FILES.cursorMcp, INIT_FILES.junieMcp] as const;

/** The end-user skill `setup init --user` drops into a Claude-format home (S-1420). */
export const USER_SKILL = ".claude/skills/axiom/SKILL.md";

export const USER_SKILL_MD = [
  "---",
  "name: axiom",
  "description: Drive the AXIOM write gate - wire a repository, read a decision, undo a session.",
  "---",
  "",
  "# AXIOM",
  "",
  "AXIOM is a write gate: it judges the tool calls an agent makes and can refuse one. A refusal",
  "carries `code`, `message` and, when there is one, `details.hint` - branch on `code`.",
  "",
  "## Wire a repository",
  "",
  "```sh",
  "axiom setup init                      # hooks + MCP + policy in the current repository",
  "axiom setup init --preset starter|strict|shared-clone",
  "axiom setup init --user               # wire every repository under this home",
  "axiom setup doctor                    # is this machine + root wired correctly?",
  "```",
  "",
  "## Read a decision",
  "",
  "```sh",
  'axiom explain "<command or path>"     # why the gate decided what it did',
  "axiom explain -1                      # the most recent decision",
  "axiom try                             # judge canned calls with this repo's policy",
  "axiom setup stats                     # decisions, latency per harness, silent-gate alarms",
  "```",
  "",
  "## Undo",
  "",
  "```sh",
  "axiom journal sessions                # one row per (agent, session), oldest first",
  "axiom journal undo last               # restore every file the last session wrote",
  "```",
  "",
  "## Turn it off",
  "",
  "```sh",
  "axiom setup off     # stop the gate running (the policy and the journal stay)",
  "axiom setup on      # put it back",
  "axiom setup remove  # take the hooks, the MCP entry and the policy out",
  "```",
  "",
].join("\n");

/** Lines that ignore the `.axiom` directory itself — negations below it can never apply. */
const AXIOM_DIR_IGNORES = new Set([".axiom", ".axiom/", "/.axiom", "/.axiom/"]);

/** True when `.gitignore` ignores the whole `.axiom/` directory (the policy files cannot be committed). */
export async function gitignoreHidesPolicy(root: string): Promise<boolean> {
  const text = await readOrUndefined(path.join(root, ".gitignore"));
  if (text === undefined) return false;
  return text.split(/\r?\n/).some((l) => AXIOM_DIR_IGNORES.has(l.trim()));
}

/** A hook command that runs the gate through the global bin or the native thin client. */
export const GATE_COMMAND_RE = /\baxiom(?:-hook)?\b.*\bgate\b/;

/**
 * Keys whose string value a harness will actually RUN. Reality check #2 (OPS-7): the fleet view
 * walked EVERY string in a hook document, so the `_note` prose of a file whose `preToolUse` was an
 * empty array ("...the axiom gate runs from the user-level hook...") counted as wiring — 28
 * checkouts were reported as protected while nothing ran.
 */
const COMMAND_KEYS: ReadonlySet<string> = new Set([
  "command",
  "bash",
  "powershell",
  "cmd",
  "script",
  "run",
]);

/** Command keys only ONE platform's harness runs; every other key is neutral. */
const WINDOWS_ONLY_COMMAND_KEYS: ReadonlySet<string> = new Set(["powershell", "cmd"]);
const POSIX_ONLY_COMMAND_KEYS: ReadonlySet<string> = new Set(["bash", "sh", "zsh"]);

/**
 * Whether a harness RUNS the command under this key on `platform` (4.0, S-1427). One entry
 * carries several spellings of the same call: `copilotHook` writes `command`, `bash` and
 * `powershell`, and only the last names the `axiom.cmd` cmd-shim. `npm i -g` creates that shim on
 * Windows and a single `axiom` on Linux/macOS (npm's `bin-links`: cmd-shim is the Windows branch),
 * so requiring the `.cmd` everywhere reported `hook.bin: fail` — and `setup doctor` exit 2 — for a
 * correct POSIX install while the command the harness actually runs resolved fine.
 */
export function commandKeyRunsOn(key: string, platform: NodeJS.Platform): boolean {
  const k = key.toLowerCase();
  if (WINDOWS_ONLY_COMMAND_KEYS.has(k)) return platform === "win32";
  if (POSIX_ONLY_COMMAND_KEYS.has(k)) return platform !== "win32";
  return true;
}

/**
 * Every gate command a hook document declares, in document order (deduplicated). Pass `platform`
 * to keep only the commands that platform's harness would run; `undefined` keeps every declared
 * one, which is what the fleet view wants when it lists the wiring of a checkout.
 */
export function gateCommandsOf(doc: unknown, platform?: NodeJS.Platform): string[] {
  const out: string[] = [];
  const walk = (v: unknown, key: string | undefined): void => {
    if (typeof v === "string") {
      if (
        key !== undefined &&
        COMMAND_KEYS.has(key.toLowerCase()) &&
        GATE_COMMAND_RE.test(v) &&
        (platform === undefined || commandKeyRunsOn(key, platform))
      ) {
        out.push(v);
      }
      return;
    }
    if (Array.isArray(v)) {
      for (const x of v) walk(x, undefined);
      return;
    }
    if (v !== null && typeof v === "object") {
      for (const [k, x] of Object.entries(v)) walk(x, k);
    }
  };
  walk(doc, undefined);
  return [...new Set(out)];
}

/** Program of a hook command line: the tokens before the first shell metacharacter, unquoted. */
export function hookArgvOf(command: string): string[] {
  const simple = command.split(/[;|&>]/)[0] ?? "";
  const out: string[] = [];
  for (const m of simple.matchAll(/"([^"]*)"|'([^']*)'|([^\s"']+)/g)) {
    const t = m[1] ?? m[2] ?? m[3] ?? "";
    if (t !== "") out.push(t);
  }
  return out;
}

/** One implementation, in the module that owns the native client (re-exported for doctor/fleet). */
export { resolveHookProgram } from "./hook-bin.js";

/**
 * Seconds a hook may take. Every harness that documents a timeout lets the tool run when it
 * fires (fail-open), and a cold Windows PowerShell start alone can exceed 5 s under load.
 */
export const HOOK_TIMEOUT_SEC = 15;

/**
 * The command word every hook calls. `axiom` / `axiom-hook` are the names a shell resolves; a
 * resolved ABSOLUTE path is also accepted (4.0, S-1412), because an npm install never puts
 * `axiom-hook` on PATH and the self-test may find it at
 * `@codai/axiom-hook-<platform>/bin/axiom-hook[.exe]`.
 */
export type GateBin = string;

export function gateCommand(bin: GateBin, format: string): string {
  return `${commandWord(bin)} gate --stdin --format ${format}`;
}

/** A path with spaces must be quoted, or the shell splits the command at the first space. */
export function commandWord(bin: GateBin): string {
  return bin.includes(" ") && !bin.startsWith('"') ? `"${bin}"` : bin;
}

function windowsExe(bin: GateBin): string {
  if (bin === "axiom") return "axiom.cmd";
  if (bin === "axiom-hook") return "axiom-hook.exe";
  // A resolved absolute path already names the file (the self-test stat'd it).
  return commandWord(bin);
}

/**
 * The same command for a harness that runs it through `powershell -Command` on Windows and
 * blocks ONLY on exit 2 (VS Code Local, Windsurf/Devin): call the `.cmd` shim/exe explicitly — a
 * bare name resolves to npm's `axiom.ps1`, which may be blocked by execution policy — and map
 * every outcome that is not the gate's own 0/2 (node missing, `axiom.cmd` not on PATH → no
 * `$LASTEXITCODE`, a crash → 1) to exit 2, because `-Command` turns any other code into 1 and 1
 * is a non-blocking warning there. Copilot CLI reads the same field and denies on 2 as well.
 */
export function gateCommandPowerShell(bin: GateBin, format: string): string {
  return `${windowsExe(bin)} gate --stdin --format ${format}; if ($LASTEXITCODE -notin 0,2) { exit 2 } else { exit $LASTEXITCODE }`;
}

/** POSIX twin of {@link gateCommandPowerShell}: `command not found` (127) or a crash → exit 2. */
export function gateCommandBash(bin: GateBin, format: string): string {
  return `${gateCommand(bin, format)}; rc=$?; [ $rc -eq 0 ] || [ $rc -eq 2 ] || exit 2; exit $rc`;
}

/**
 * Codex `commandWindows` / TOML `command_windows`: the shim/exe and nothing else. Codex does not
 * run it through `powershell -Command`, so a `; exit $LASTEXITCODE` suffix became arguments of
 * the gate (usage error → no verdict).
 */
export function gateCommandWindows(bin: GateBin, format: string): string {
  return `${windowsExe(bin)} gate --stdin --format ${format}`;
}

/**
 * PostToolUse check (S-1205): always the global `axiom` bin — the thin client and the daemon
 * answer PreToolUse only, and a post check is never on the deny-latency path.
 */
export function gatePostCommand(format: string): string {
  return `axiom gate --stdin --post --format ${format}`;
}

export function gatePostCommandPowerShell(format: string): string {
  return `axiom.cmd gate --stdin --post --format ${format}; exit $LASTEXITCODE`;
}

export function gatePostCommandWindows(format: string): string {
  return `axiom.cmd gate --stdin --post --format ${format}`;
}

/** First global bin that understands `axiom gate --post` (older gates reject the flag). */
export const POST_MIN_VERSION = "2.6.0";

/** A gate command (pre or post) that carries `--post`. */
export function isPostGateCommand(cmd: string): boolean {
  return GATE_COMMAND_RE.test(cmd) && /(?:^|\s)--post(?:\s|;|$)/.test(cmd);
}

/**
 * `.github/hooks/axiom-gate.json` — read by VS Code (Local harness and Agent Host), Copilot CLI
 * and the Copilot cloud agent. VS Code only understands `command` / `bash` / `powershell`
 * (`exec`/`args` is Copilot-CLI-only and made VS Code skip the hook silently — 0 gate runs in
 * ~11k tool calls, 2026-10-14). `bash` serves POSIX and the Linux cloud agent; `--format auto`
 * answers each harness in its own shape. `postToolUse` (S-1205): VS Code maps the Copilot event
 * name to its PostToolUse (which honours `decision: "block"`); Copilot CLI reads only
 * `additionalContext` there.
 */
export function copilotHook(bin: GateBin = "axiom"): Record<string, unknown> {
  return {
    version: 1,
    hooks: {
      preToolUse: [
        {
          type: "command",
          command: gateCommand(bin, "auto"),
          bash: gateCommandBash(bin, "auto"),
          powershell: gateCommandPowerShell(bin, "auto"),
          timeoutSec: HOOK_TIMEOUT_SEC,
        },
      ],
      postToolUse: [COPILOT_POST_ENTRY],
    },
  };
}

export const COPILOT_POST_ENTRY = {
  type: "command",
  command: gatePostCommand("auto"),
  bash: gatePostCommand("auto"),
  powershell: gatePostCommandPowerShell("auto"),
  timeoutSec: HOOK_TIMEOUT_SEC,
};

/** Global bin, never `npx` — `npx` resolution alone exceeds every harness hook timeout (hooks.md). */
export const COPILOT_HOOK = copilotHook("axiom");

/** `--daemon`: same document, the native thin client (falls back to in-process `axiom gate`). */
export const COPILOT_HOOK_DAEMON = copilotHook("axiom-hook");

/** File tools + shell (Claude names it `PowerShell` on Windows without Git Bash). */
export const CLAUDE_MATCHER = "Write|Edit|MultiEdit|NotebookEdit|Bash|PowerShell";

/** `onFailure: "block"` (Claude Code ≥ 2.1.295): a crashed or timed-out gate refuses the tool. */
export const CLAUDE_HOOK_ENTRY = {
  matcher: CLAUDE_MATCHER,
  hooks: [
    {
      type: "command",
      command: gateCommand("axiom", "claude"),
      timeout: HOOK_TIMEOUT_SEC,
      onFailure: "block",
    },
  ],
};

/** `--daemon`: Claude posts the payload to the resident daemon; `onFailure: block` = fail-closed. */
export const CLAUDE_HTTP_HOOK_ENTRY = {
  matcher: CLAUDE_MATCHER,
  hooks: [
    {
      type: "http",
      url: `http://${DAEMON_DEFAULT_HOST}:${DAEMON_DEFAULT_PORT}${CLAUDE_HOOK_PATH}`,
      timeout: 5,
      onFailure: "block",
    },
  ],
};

/** Tools whose PostToolUse payload tells us what changed (Bash: `tool_response.bashEditDiff`). */
export const CLAUDE_POST_MATCHER = "Bash|PowerShell|Write|Edit|MultiEdit";

/**
 * S-1205: after the tool ran, check what it ACTUALLY changed. A post hook cannot undo — on a
 * protected path it returns `{"decision":"block","reason":…}` so Claude is told to revert. No
 * `onFailure`: there is nothing left to block once the tool has run.
 */
export const CLAUDE_POST_HOOK_ENTRY = {
  matcher: CLAUDE_POST_MATCHER,
  hooks: [{ type: "command", command: gatePostCommand("claude"), timeout: HOOK_TIMEOUT_SEC }],
};

/**
 * npm spec of the AXIOM MCP server written into every harness entry: the SAME major as this
 * build (A3-2/DX-3). It used to be the literal `@codai/axiom-mcp@2`, so a fresh `init` wired the
 * 2.x server — which cannot read a 3.0+ plan or profile and carries the 2.x apply bugs
 * (`SECURITY.md` calls that line unsupported). `doctor` and `--upgrade` read entries through
 * `npxMcpArgs`, which accepts any spec, so an old `@2` entry is still recognised (and rewritten
 * with `--upgrade`).
 */
/** Major of the running build: what every generated MCP entry must name (A3-2). */
export const AXIOM_MCP_MAJOR: string = PACKAGE_VERSION.split(".")[0] ?? "";

/** Any `@codai/axiom-mcp` version spec, with or without a major (`@2`, `@3.1.0`, bare). */
export const AXIOM_PKG_RE: RegExp = /^@codai\/axiom-mcp(?:@[^\s]*)?$/;

/** Major pinned by an `@codai/axiom-mcp@<major>` spec, or `undefined` when it names none. */
export function axiomMcpSpecMajor(spec: string): string | undefined {
  return /^@codai\/axiom-mcp@(\d+)(?:[.\-+].*)?$/.exec(spec)?.[1];
}

export function axiomMcpSpec(version: string = PACKAGE_VERSION): string {
  const major = version.split(".")[0];
  return major === undefined || major === "" ? "@codai/axiom-mcp" : `@codai/axiom-mcp@${major}`;
}

export const MCP_SERVER_ENTRY = {
  type: "stdio",
  command: "npx",
  // biome-ignore lint/suspicious/noTemplateCurlyInString: VS Code substitutes ${workspaceFolder} itself.
  args: ["-y", axiomMcpSpec(), "mcp", "--root", "${workspaceFolder}"],
};

/** Cursor interpolates `${workspaceFolder}` in mcp.json command/args/env. */
export const CURSOR_MCP_ENTRY = {
  command: "npx",
  // biome-ignore lint/suspicious/noTemplateCurlyInString: Cursor substitutes ${workspaceFolder} itself.
  args: ["-y", axiomMcpSpec(), "mcp", "--root", "${workspaceFolder}"],
};

/** Harnesses without a documented workspace variable: the server starts in the project dir. */
export const PROJECT_MCP_ENTRY = {
  command: "npx",
  args: ["-y", axiomMcpSpec(), "mcp", "--root", "."],
};

export const CODEX_MCP_TOML = [
  "[mcp_servers.axiom]",
  'command = "npx"',
  `args = ["-y", "${axiomMcpSpec()}", "mcp", "--root", "."]`,
];

export function cursorHooks(bin: GateBin = "axiom"): Record<string, unknown> {
  const command = gateCommand(bin, "cursor");
  return {
    version: 1,
    hooks: {
      preToolUse: [{ command, matcher: "Write|Delete|Shell", timeout: 10, failClosed: true }],
      beforeShellExecution: [{ command, timeout: 10, failClosed: true }],
    },
  };
}

/** Windsurf/Devin pre-hooks AXIOM wires; `pre_mcp_tool_use` gates MCP write tools too. */
export const WINDSURF_EVENTS = ["pre_write_code", "pre_run_command", "pre_mcp_tool_use"] as const;

export function windsurfHooks(bin: GateBin = "axiom"): Record<string, unknown> {
  // Only exit 2 blocks in Windsurf/Devin: `command` runs via `bash -c`, `powershell` via
  // `powershell -Command` — both map a crash / missing node to 2.
  const entry = () => ({
    command: gateCommandBash(bin, "windsurf"),
    powershell: gateCommandPowerShell(bin, "windsurf"),
  });
  return { hooks: Object.fromEntries(WINDSURF_EVENTS.map((e) => [e, [entry()]])) };
}

/**
 * Codex matches shell commands AND unified exec (`exec_command`) as `Bash`, and `apply_patch`
 * also as `Edit`/`Write` (developers.openai.com/codex/hooks) — no separate PowerShell tool name
 * is documented, so `Bash` covers Windows shells too.
 */
export const CODEX_MATCHER = "^(Bash|apply_patch|Edit|Write)$";

export function codexHookEntry(bin: GateBin = "axiom"): Record<string, unknown> {
  const command = gateCommand(bin, "codex");
  return {
    matcher: CODEX_MATCHER,
    hooks: [
      {
        type: "command",
        command,
        commandWindows: gateCommandWindows(bin, "codex"),
        timeout: 10,
        statusMessage: "AXIOM gate",
      },
    ],
  };
}

/** Codex PostToolUse: `decision: "block"` replaces the tool result with the reason. */
export function codexPostHookEntry(): Record<string, unknown> {
  return {
    matcher: CODEX_MATCHER,
    hooks: [
      {
        type: "command",
        command: gatePostCommand("codex"),
        commandWindows: gatePostCommandWindows("codex"),
        timeout: 10,
        statusMessage: "AXIOM post-write check",
      },
    ],
  };
}

/**
 * Kiro (kiro.dev/docs/hooks): `.kiro/hooks/<id>.json`, `{version:"v1", hooks:[…]}`. PreToolUse
 * blocks on ANY non-zero exit (stderr goes to the agent), so `--format kiro` = no stdout, reason
 * on stderr, exit 2 on deny — and a crash blocks too. `write` / `shell` are Kiro's built-in tool
 * categories (each matcher entry is also a regex over tool ids); `@mcp` gates MCP tools.
 */
export const KIRO_MATCHER = "write|shell|@mcp";

export function kiroHooks(bin: GateBin = "axiom"): Record<string, unknown> {
  return {
    version: "v1",
    hooks: [
      {
        name: "axiom-gate",
        description: "AXIOM write gate (axiom init)",
        trigger: "PreToolUse",
        matcher: KIRO_MATCHER,
        action: { type: "command", command: gateCommand(bin, "kiro") },
        timeout: HOOK_TIMEOUT_SEC,
      },
    ],
  };
}

/** OpenCode loads every file in `.opencode/plugins/`; the plugin source lives in assets/. */
export const OPENCODE_PLUGIN = OPENCODE_PLUGIN_JS;

export function geminiHookEntry(bin: GateBin = "axiom"): Record<string, unknown> {
  return {
    matcher: "write_file|replace|run_shell_command",
    hooks: [
      {
        name: "axiom-gate",
        type: "command",
        command: gateCommand(bin, "gemini"),
        timeout: 10000,
      },
    ],
  };
}

/**
 * User-level only (`~/.junie/config.json`): project hooks are ignored by default. A user hook
 * serves every project, so the snippet pins `--root` (the payload `cwd` still wins when sent).
 */
export function junieUserHooks(bin: GateBin = "axiom", root?: string): Record<string, unknown> {
  const rootArg =
    root === undefined ? "" : ` --root ${/[\s"]/.test(root) ? JSON.stringify(root) : root}`;
  return {
    hooks: {
      PreToolUse: [
        {
          matcher: "Write|Edit|Bash",
          hooks: [
            { type: "command", command: `${gateCommand(bin, "junie")}${rootArg}`, timeout: 10 },
          ],
        },
      ],
    },
  };
}

export const JUNIE_GUIDELINES_MARKER = "<!-- axiom -->";

export const JUNIE_GUIDELINES_BLOCK = [
  JUNIE_GUIDELINES_MARKER,
  "## AXIOM write gate",
  "",
  "This repository is guarded by AXIOM. For multi-file or sensitive changes use the `axiom_write`",
  "MCP tool (call it once for a preview, then again with `confirmDigest`); never edit `.axiom/`,",
  "`.git/`, lockfiles or `.env*` files.",
];

const CLINE_CANCEL_NOT_FOUND =
  '{"cancel":true,"errorMessage":"AXIOM gate unavailable: axiom not on PATH"}';
const CLINE_CANCEL_FAILED =
  '{"cancel":true,"errorMessage":"AXIOM gate unavailable: axiom failed to run"}';

/** POSIX hook (mode 0755). Cline ignores exit codes, so every failure prints a cancel document. */
export function clineHookSh(bin: GateBin = "axiom"): string {
  return [
    "#!/usr/bin/env sh",
    "# AXIOM gate (axiom init). Cline ignores exit codes: a gate that cannot run prints a cancel.",
    `command -v ${bin} >/dev/null 2>&1 || { printf '%s\\n' '${CLINE_CANCEL_NOT_FOUND}'; exit 0; }`,
    `out=$(${gateCommand(bin, "cline")})`,
    "rc=$?",
    'if [ -n "$out" ]; then',
    "  printf '%s\\n' \"$out\"",
    'elif [ "$rc" -ne 0 ]; then',
    `  printf '%s\\n' '${CLINE_CANCEL_FAILED}'`,
    "fi",
    "exit 0",
    "",
  ].join("\n");
}

/** Windows hook, run as `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File`. */
export function clineHookPs1(bin: GateBin = "axiom"): string {
  return [
    "# AXIOM gate (axiom init). Cline ignores exit codes: a gate that cannot run prints a cancel.",
    "$OutputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
    `if (-not (Get-Command ${bin} -ErrorAction SilentlyContinue)) {`,
    `  [Console]::Out.WriteLine('${CLINE_CANCEL_NOT_FOUND}')`,
    "  exit 0",
    "}",
    "try {",
    "  $payload = [Console]::In.ReadToEnd()",
    `  $out = ($payload | & ${gateCommand(bin, "cline")}) -join "\`n"`,
    "  if ($out.Trim() -ne '') {",
    "    [Console]::Out.WriteLine($out)",
    "  } elseif ($LASTEXITCODE -ne 0) {",
    `    [Console]::Out.WriteLine('${CLINE_CANCEL_FAILED}')`,
    "  }",
    "} catch {",
    `  [Console]::Out.WriteLine('${CLINE_CANCEL_FAILED}')`,
    "}",
    "exit 0",
    "",
  ].join("\n");
}

const BUILTIN_PROFILE_NAMES = new Set(["default", "strict", "permissive"]);

/** Repo directory name → a valid, non-builtin profile name (`^[a-z0-9][a-z0-9._-]{0,63}$`). */
export function profileNameFor(dir: string): string {
  let n = path
    .basename(dir)
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .slice(0, 64)
    .replace(/[-.]+$/, "");
  if (n === "") n = "repo";
  // A repo profile named like a builtin would `extends` itself (cycle).
  if (BUILTIN_PROFILE_NAMES.has(n)) n = `${n}-repo`;
  return n;
}

export function repoProfile(name: string): Record<string, unknown> {
  return {
    apiVersion: "axiom.codai.ro/v3",
    kind: "Profile",
    name,
    extends: "default",
    facts: { allowRepo: true, allowGuards: false },
    checks: [
      {
        id: "repo.noOverwriteOf",
        predicate: "repo.noOverwriteOf",
        params: {
          globs: [
            ".git/**",
            ".axiom/**",
            ".github/**",
            "pnpm-lock.yaml",
            "**/*.lock",
            ".env*",
            "**/.env*",
          ],
        },
      },
      { id: "content.noSecrets", predicate: "content.noSecrets", params: {} },
      {
        id: "path.deny",
        predicate: "path.deny",
        params: { globs: ["**/node_modules/**", "**/.next/**", "**/dist/**", "**/.turbo/**"] },
      },
    ],
  };
}

export const GATE_PROFILE = {
  version: 3,
  deny: [
    ".git/**",
    ".axiom/**",
    ".github/**",
    "pnpm-lock.yaml",
    "**/*.lock",
    ".env",
    ".env.*",
    "**/.env",
    "**/.env.*",
    "**/node_modules/**",
    "**/.next/**",
    "**/dist/**",
  ],
  noSecrets: true,
  pii: false,
  maxBytes: 262144,
  steer: "hint",
  record: true,
  // S-1418: undo is on for an initialised repository - every allowed write keeps a pre-image, and
  // an allowed recursive delete snapshots the tree it is about to remove (bounded).
  undo: true,
  // 3.0 (D-44): safe by default — the house command pack, and the four irreversible git
  // operations stay denied in every mode and cannot be overridden.
  mode: "enforce",
  commands: { pack: "house" },
  hard: ["house.forcePush", "house.resetHard", "house.cleanForce", "house.worktreeRemoveForce"],
};

/** `setup init --preset` (S-1417): the three starting postures. */
export type Preset = "starter" | "strict" | "shared-clone";

export function isPreset(v: string): v is Preset {
  return v === "starter" || v === "strict" || v === "shared-clone";
}

/**
 * The repository gate profile to write, adjusted by the preset:
 *   starter       the portable minimum: the `core` pack only.
 *   shared-clone  `core` + the shared-clone workflow rules (the `house` alias) - the default.
 *   strict        `house` plus every topic pack, `outside: deny`, no overrides, PII scanning on.
 */
export function presetGateProfile(preset: Preset | undefined): Record<string, unknown> {
  const doc = JSON.parse(JSON.stringify(GATE_PROFILE)) as Record<string, unknown>;
  const commands: Record<string, unknown> = { ...(doc.commands as Record<string, unknown>) };
  if (preset === "starter") commands.pack = "core";
  else if (preset === "shared-clone") commands.pack = "house";
  else if (preset === "strict") {
    commands.pack = "house";
    commands.packs = ["cloud", "kubernetes", "database", "iac", "secrets"];
    doc.outside = "deny";
    doc.override = false;
    doc.pii = true;
  }
  doc.commands = commands;
  return doc;
}

// ------------------------------------------------- shared with doctor (S-1204) --

/** First version whose strict gate profile schema knows `steer` / `steerGlobs` / `record`. */
export const STEER_MIN_VERSION = "2.5.0";
/** First version whose strict gate profile schema knows `ask`. */
export const ASK_MIN_VERSION = "2.7.0";
export const DAEMON_HEALTH_TIMEOUT_MS = 1000;

export function compareVersions(a: string, b: string): number {
  const parse = (v: string) =>
    (/(\d+)\.(\d+)\.(\d+)/.exec(v)?.slice(1) ?? ["0", "0", "0"]).map(Number);
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** True when the located bin reports a version ≥ `min` (unknown version → false). */
export function binAtLeast(
  bin: { version?: string | undefined } | undefined,
  min: string,
): boolean {
  return bin?.version !== undefined && compareVersions(bin.version, min) >= 0;
}

function execFileText(file: string, args: readonly string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout) =>
      err === null ? resolve(String(stdout)) : reject(err),
    );
  });
}

/** `where axiom` / `which axiom` (no shell), then the version from the bin or its package. */
export function defaultBinLocator(): BinLocator {
  return async () => {
    const win = process.platform === "win32";
    let found: string | undefined;
    try {
      const out = await execFileText(win ? "where" : "which", ["axiom"], 5000);
      const lines = out
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l !== "");
      // `where` also lists npm's extensionless sh shim; the .exe/.cmd is what a hook runs.
      found = (win ? lines.find((l) => /\.(exe|cmd)$/i.test(l)) : undefined) ?? lines[0];
    } catch {
      return undefined;
    }
    if (found === undefined) return undefined;
    // Windows shims (.cmd/.ps1/sh) cannot be execFile'd without a shell: read the package instead.
    if (win && !/\.exe$/i.test(found)) {
      const dir = path.dirname(found);
      for (const pkg of [
        path.join(dir, "node_modules", "@codai", "axiom-mcp", "package.json"),
        path.join(dir, "global", "5", "node_modules", "@codai", "axiom-mcp", "package.json"),
      ]) {
        try {
          const v = (JSON.parse(await readFile(pkg, "utf8")) as { version?: unknown }).version;
          if (typeof v === "string") return { path: found, version: v };
        } catch {
          // try the next layout
        }
      }
      return { path: found };
    }
    try {
      const v = (await execFileText(found, ["--version"], 5000)).trim();
      return v === "" ? { path: found } : { path: found, version: v };
    } catch {
      return { path: found };
    }
  };
}

/** node:http GET of the daemon health endpoint, 1 s budget, loopback only. */
export function defaultHealthFetch(timeoutMs = DAEMON_HEALTH_TIMEOUT_MS): HealthFetcher {
  return (state) =>
    new Promise((resolve, reject) => {
      // daemon.json is user-writable: never talk to a non-loopback host.
      if (!isLoopbackHost(state.host)) {
        reject(new Error(`daemon host ${state.host} is not loopback`));
        return;
      }
      // Protocol 2: no bearer is ever sent (responses are MAC-signed instead).
      const headers: Record<string, string> = { [H_PROTOCOL]: String(DAEMON_PROTOCOL) };
      const req = request(
        { host: state.host, port: state.port, path: HEALTH_PATH, method: "GET", headers },
        (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (c: string) => {
            if (body.length < 65_536) body += c;
          });
          res.on("end", () => {
            let doc: unknown;
            try {
              doc = JSON.parse(body);
            } catch {
              doc = undefined;
            }
            resolve({ status: res.statusCode ?? 0, body: doc });
          });
          res.on("error", reject);
        },
      );
      req.setTimeout(timeoutMs, () => req.destroy(new Error("timeout")));
      req.on("error", reject);
      req.end();
    });
}

/** `~/.axiom/daemon.json` exists and its daemon answers 200 on `/v1/health`. */
export function defaultDaemonRunning(
  home?: string,
  fetchHealth: HealthFetcher = defaultHealthFetch(),
): () => Promise<boolean> {
  return async () => {
    const state = await readDaemonState(home);
    if (state === undefined) return false;
    try {
      return (await fetchHealth(state)).status === 200;
    } catch {
      return false;
    }
  };
}

async function readOrUndefined(abs: string): Promise<string | undefined> {
  try {
    return await readFile(abs, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
}

async function exists(root: string, rel: string): Promise<boolean> {
  return stat(path.join(root, rel)).then(
    () => true,
    () => false,
  );
}

/** Marker dir → harness, in detection order. */
const HARNESS_MARKERS: readonly [string, HarnessName][] = [
  [".github", "copilot"],
  [".claude", "claude"],
  [".codex", "codex"],
  [".vscode", "vscode"],
  [".cursor", "cursor"],
  [".windsurf", "windsurf"],
  [".devin", "windsurf"],
  [".gemini", "gemini"],
  [".junie", "junie"],
  [".clinerules", "cline"],
  [".kiro", "kiro"],
  [".opencode", "opencode"],
];

async function isDir(root: string, rel: string): Promise<boolean> {
  return stat(path.join(root, rel)).then(
    (s) => s.isDirectory(),
    () => false,
  );
}

/** `auto`: one harness per marker dir present; none → copilot + vscode. */
export async function detectHarnesses(
  root: string,
  arg: HarnessArg = "auto",
): Promise<HarnessName[]> {
  if (arg !== "auto") return [arg];
  const found: HarnessName[] = [];
  for (const [dir, h] of HARNESS_MARKERS) {
    if (!found.includes(h) && (await isDir(root, dir))) found.push(h);
  }
  return found.length === 0 ? ["copilot", "vscode"] : found;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function json(v: unknown): string {
  return `${JSON.stringify(v, null, 2)}\n`;
}

class Writer {
  readonly files: InitFileResult[] = [];
  /** Dry run: every write that WOULD happen, in order (current text → new text). */
  readonly planned: { path: string; before: string | undefined; after: string }[] = [];
  private readonly root: string;
  private readonly force: boolean;
  private readonly dry: boolean;
  constructor(root: string, force: boolean, dry = false) {
    this.root = root;
    this.force = force;
    this.dry = dry;
  }

  private async write(rel: string, text: string, mode?: "0644" | "0755"): Promise<void> {
    // Contained: rejects a symlink/junction segment (ERR_SYMLINK_IN_PATH) or an escape.
    const { abs } = await resolveContained(this.root, rel);
    if (this.dry) {
      this.planned.push({ path: rel, before: await readOrUndefined(abs), after: text });
      return;
    }
    await writeAtomic(abs, new TextEncoder().encode(text), mode);
  }

  /** Unified diff of the planned writes (dry run). */
  diff(): string {
    const enc = new TextEncoder();
    return unifiedDiff(
      this.planned.map((p) => ({
        path: p.path,
        before: p.before === undefined ? undefined : enc.encode(p.before),
        after: enc.encode(p.after),
      })),
    );
  }

  private record(rel: string, action: InitAction, reason?: string): void {
    this.files.push(reason === undefined ? { path: rel, action } : { path: rel, action, reason });
  }

  /** Whole-file ownership: create, or `updated` with `force`, else `skipped (exists)`. */
  async owned(rel: string, text: string, mode?: "0644" | "0755"): Promise<void> {
    await resolveContained(this.root, rel);
    const current = await readOrUndefined(path.join(this.root, rel));
    if (current === undefined) {
      await this.write(rel, text, mode);
      this.record(rel, "created");
    } else if (current === text) {
      this.record(rel, "skipped", "up to date");
    } else if (this.force) {
      await this.write(rel, text, mode);
      this.record(rel, "updated");
    } else {
      this.record(rel, "skipped", "exists");
    }
  }

  /** Dry run into a directory that does not exist yet: every file would be created. */
  planCreate(rel: string, text: string): void {
    this.planned.push({ path: rel, before: undefined, after: text });
    this.record(rel, "created");
  }

  /**
   * Append-only text file (TOML, Markdown): when `marker` is absent, append `block`; never
   * rewrite existing content (we cannot round-trip TOML/Markdown edits safely).
   */
  /** Overwrite a file we own and know to be broken (no `--force` needed). */
  async replaceOwned(rel: string, text: string, reason: string): Promise<void> {
    await this.write(rel, text);
    this.record(rel, "updated", reason);
  }

  async appendBlock(rel: string, marker: RegExp, block: readonly string[]): Promise<void> {
    await resolveContained(this.root, rel);
    const current = await readOrUndefined(path.join(this.root, rel));
    if (current !== undefined && marker.test(current)) {
      this.record(rel, "skipped", "already configured");
      return;
    }
    const eol = current?.includes("\r\n") ? "\r\n" : "\n";
    const body = block.join(eol) + eol;
    if (current === undefined || current === "") {
      await this.write(rel, body);
      this.record(rel, current === undefined ? "created" : "updated");
      return;
    }
    const sep = current.endsWith("\n") ? eol : eol + eol;
    await this.write(rel, `${current}${sep}${body}`);
    this.record(rel, "merged");
  }

  /**
   * Shared JSON file: `edit(doc)` returns "present" (our entry is already there), or mutates
   * `doc` and returns "added" / "replaced". Replacement only happens with `force`.
   */
  async mergeJson(
    rel: string,
    fresh: () => Record<string, unknown>,
    edit: (doc: Record<string, unknown>, force: boolean) => "present" | "added" | "replaced",
  ): Promise<void> {
    await resolveContained(this.root, rel);
    const current = await readOrUndefined(path.join(this.root, rel));
    if (current === undefined) {
      await this.write(rel, json(fresh()));
      this.record(rel, "created");
      return;
    }
    let doc: unknown;
    try {
      doc = JSON.parse(current);
    } catch {
      // JSONC (comments) or broken JSON: never rewrite a file we cannot round-trip.
      this.record(rel, "skipped", "not plain JSON; add the entry by hand");
      return;
    }
    if (!isRecord(doc)) {
      this.record(rel, "skipped", "top level is not an object");
      return;
    }
    const r = edit(doc, this.force);
    if (r === "present") {
      this.record(rel, "skipped", "already configured");
      return;
    }
    await this.write(rel, json(doc));
    this.record(rel, r === "added" ? "merged" : "updated");
  }

  /**
   * `--upgrade`: edit an EXISTING plain-JSON file in place. `edit(doc)` mutates and returns the
   * reasons of what it changed; none → `skipped (up to date)`. A missing file is not created,
   * a JSONC file is never rewritten.
   */
  async upgradeJson(rel: string, edit: (doc: Record<string, unknown>) => string[]): Promise<void> {
    await resolveContained(this.root, rel);
    const current = await readOrUndefined(path.join(this.root, rel));
    if (current === undefined) return;
    let doc: unknown;
    try {
      doc = JSON.parse(current);
    } catch {
      this.record(rel, "skipped", "not plain JSON; upgrade by hand");
      return;
    }
    if (!isRecord(doc)) {
      this.record(rel, "skipped", "top level is not an object");
      return;
    }
    const reasons = edit(doc);
    if (reasons.length === 0) {
      this.record(rel, "skipped", "up to date");
      return;
    }
    await this.write(rel, json(doc));
    this.record(rel, "updated", reasons.join("; "));
  }

  /** `--upgrade` for a text file: `edit(text)` → new text + reasons; missing file untouched. */
  async upgradeText(
    rel: string,
    edit: (text: string) => { text: string; reasons: string[] },
  ): Promise<void> {
    await resolveContained(this.root, rel);
    const current = await readOrUndefined(path.join(this.root, rel));
    if (current === undefined) return;
    const r = edit(current);
    if (r.reasons.length === 0 || r.text === current) {
      this.record(rel, "skipped", "up to date");
      return;
    }
    await this.write(rel, r.text);
    this.record(rel, "updated", r.reasons.join("; "));
  }

  /** `setup off|remove`: delete a file `init` owns outright; absent → `skipped (absent)`. */
  async removeOwned(rel: string): Promise<void> {
    const { abs } = await resolveContained(this.root, rel);
    const current = await readOrUndefined(abs);
    if (current === undefined) {
      this.record(rel, "skipped", "absent");
      return;
    }
    if (this.dry) {
      this.planned.push({ path: rel, before: current, after: "" });
      this.record(rel, "updated", "would remove");
      return;
    }
    await rm(abs, { force: true });
    this.record(rel, "updated", "removed");
  }

  async appendLines(rel: string, lines: readonly string[]): Promise<void> {
    await resolveContained(this.root, rel);
    const current = await readOrUndefined(path.join(this.root, rel));
    const have = new Set((current ?? "").split(/\r?\n/).map((l) => l.trim()));
    const missing = lines.filter((l) => !have.has(l));
    if (missing.length === 0) {
      this.record(rel, "skipped", "already present");
      return;
    }
    const eol = current?.includes("\r\n") ? "\r\n" : "\n";
    const prefix =
      current === undefined || current === ""
        ? ""
        : current.endsWith("\n")
          ? current
          : current + eol;
    await this.write(rel, `${prefix}${missing.join(eol)}${eol}`);
    this.record(rel, current === undefined ? "created" : "updated");
  }
}

/** An object that exists only to carry a gate command (`{type:"command",command:"axiom gate ..."}`). */
function isGateLeaf(v: unknown): boolean {
  if (!isRecord(v)) return false;
  const vals = Object.values(v);
  if (!vals.some((x) => typeof x === "string")) return false;
  if (vals.some((x) => isRecord(x) || Array.isArray(x))) return false;
  return gateCommandsOf(v).length > 0;
}

/** Remove every gate-command entry, and the containers it emptied, from a hook document. */
function stripGate(node: unknown): { value: unknown; removed: number } {
  if (Array.isArray(node)) {
    const out: unknown[] = [];
    let removed = 0;
    for (const item of node) {
      if (isGateLeaf(item)) {
        removed++;
        continue;
      }
      const r = stripGate(item);
      removed += r.removed;
      // A container that existed only to hold the gate entry (`{}`, or a matcher left without its
      // `hooks` array) goes too; anything that still holds a command or an object stays.
      if (
        r.removed > 0 &&
        isRecord(r.value) &&
        !Object.values(r.value).some((x) => isRecord(x) || Array.isArray(x))
      ) {
        continue;
      }
      out.push(r.value);
    }
    return { value: out, removed };
  }
  if (isRecord(node)) {
    const out: Record<string, unknown> = {};
    let removed = 0;
    for (const [k, v] of Object.entries(node)) {
      const r = stripGate(v);
      removed += r.removed;
      // A key whose value became an empty array (`hooks: []`) or an empty object is gone too.
      if (
        r.removed > 0 &&
        ((Array.isArray(r.value) && r.value.length === 0) ||
          (isRecord(r.value) && Object.keys(r.value).length === 0))
      ) {
        continue;
      }
      out[k] = r.value;
    }
    return { value: out, removed };
  }
  return { value: node, removed: 0 };
}

/** `Writer.upgradeJson` edit: strip the gate entries, reporting how many went. */
export function stripHookEntries(doc: Record<string, unknown>): string[] {
  const r = stripGate(doc);
  if (r.removed === 0) return [];
  for (const k of Object.keys(doc)) delete doc[k];
  Object.assign(doc, r.value as Record<string, unknown>);
  return [`removed ${r.removed} axiom hook entry(ies)`];
}

/** `Writer.upgradeJson` edit: strip the AXIOM MCP server entry from `servers` / `mcpServers`. */
export function stripAxiomMcp(doc: Record<string, unknown>): string[] {
  const reasons: string[] = [];
  for (const key of ["servers", "mcpServers"]) {
    const child = doc[key];
    if (isRecord(child) && "axiom" in child) {
      delete child.axiom;
      reasons.push(`${key}.axiom`);
    }
  }
  return reasons;
}

export interface UnwireResult {
  files: InitFileResult[];
  diff?: string;
}

/**
 * `setup off` / `setup remove`: take the gate back OUT of a repository without touching anything
 * AXIOM did not write. `off` strips only the hook entries (the gate stops running); `remove`
 * additionally strips the MCP server entry and the two policy files. The journal, the CAS and the
 * undo logs are never touched. With `dryRun` nothing is written and the diff is returned instead.
 */
export async function unwire(
  root: string,
  opts: { dryRun?: boolean; mcp?: boolean; policy?: boolean } = {},
): Promise<UnwireResult> {
  // realpath first, exactly like `runInit` / `runManaged`: every write below goes through
  // `resolveContained`, which compares REAL paths, so a root reached through a symlink, a junction
  // or a Windows 8.3 alias (CI: `RUNNER~1`) had each legitimate write refused as an escape
  // (ERR_CONTAINMENT). A root that does not exist keeps its raw path: there is nothing to unwire.
  const abs = path.resolve(root);
  const real = (await stat(abs).then(
    (s) => s.isDirectory(),
    () => false,
  ))
    ? await realDir(abs, "ERR_ROOT_NOT_DIR")
    : abs;
  const w = new Writer(real, false, opts.dryRun ?? false);
  for (const rel of HOOK_MERGE_FILES) await w.upgradeJson(rel, stripHookEntries);
  for (const rel of HOOK_OWNED_FILES) await w.removeOwned(rel);
  if (opts.mcp === true) for (const rel of MCP_MERGE_FILES) await w.upgradeJson(rel, stripAxiomMcp);
  if (opts.policy === true) {
    await w.removeOwned(INIT_FILES.gateProfile);
    await w.removeOwned(".axiom/axiom.json");
  }
  return opts.dryRun === true ? { files: w.files, diff: w.diff() } : { files: w.files };
}

type Merge = "present" | "added" | "replaced";

function combine(results: readonly Merge[]): Merge {
  if (results.every((r) => r === "present")) return "present";
  return results.includes("replaced") ? "replaced" : "added";
}

function child(doc: Record<string, unknown>, key: string): Record<string, unknown> {
  const v = doc[key];
  if (isRecord(v)) return v;
  const fresh: Record<string, unknown> = {};
  doc[key] = fresh;
  return fresh;
}

function mergeServer(
  doc: Record<string, unknown>,
  key: "servers" | "mcpServers",
  entry: Record<string, unknown>,
  force: boolean,
): Merge {
  const servers = child(doc, key);
  const had = servers.axiom !== undefined;
  if (had && !force) return "present";
  servers.axiom = entry;
  return had ? "replaced" : "added";
}

function mergeMcp(doc: Record<string, unknown>, force: boolean): Merge {
  return mergeServer(doc, "servers", MCP_SERVER_ENTRY, force);
}

/** Flat hook entry (`{command, …}`: Cursor, Windsurf) that runs the gate. */
export function isFlatGateEntry(v: unknown): boolean {
  return isRecord(v) && typeof v.command === "string" && GATE_COMMAND_RE.test(v.command);
}

/** A Copilot-format entry that ONLY uses `exec`/`args` (Copilot CLI) — invisible to VS Code. */
export function isExecOnlyGateEntry(v: unknown): boolean {
  if (!isRecord(v) || typeof v.exec !== "string") return false;
  if (v.command !== undefined || v.bash !== undefined || v.powershell !== undefined) return false;
  const args = Array.isArray(v.args)
    ? v.args.filter((a): a is string => typeof a === "string")
    : [];
  return GATE_COMMAND_RE.test([v.exec, ...args].join(" "));
}

/** `.github/hooks/axiom-gate.json` written by axiom < 2.5.2: every preToolUse entry is exec-only. */
export async function isLegacyExecHook(abs: string): Promise<boolean> {
  const text = await readOrUndefined(abs);
  if (text === undefined) return false;
  try {
    const doc = JSON.parse(text) as unknown;
    const list = isRecord(doc) && isRecord(doc.hooks) ? doc.hooks.preToolUse : undefined;
    return Array.isArray(list) && list.length > 0 && list.every(isExecOnlyGateEntry);
  } catch {
    return false;
  }
}

/** Claude-style hook hit `{hooks:[…]}`: a gate command (`axiom` / `axiom-hook`) or the daemon http hook. */
export function isAxiomGateHook(h: unknown): boolean {
  if (!isRecord(h)) return false;
  if (typeof h.command === "string" && GATE_COMMAND_RE.test(h.command)) return true;
  return h.type === "http" && typeof h.url === "string" && h.url.endsWith(CLAUDE_HOOK_PATH);
}

export function isAxiomGateEntry(v: unknown): boolean {
  return isRecord(v) && Array.isArray(v.hooks) && v.hooks.some(isAxiomGateHook);
}

/** Claude/Codex-style entry whose hooks run `axiom gate … --post`. */
export function isAxiomPostEntry(v: unknown): boolean {
  return (
    isRecord(v) &&
    Array.isArray(v.hooks) &&
    v.hooks.some(
      (h) => isRecord(h) && typeof h.command === "string" && isPostGateCommand(h.command),
    )
  );
}

/** Copilot-format entry (`command`/`bash`/`powershell`) that runs `axiom gate … --post`. */
export function isCopilotPostEntry(v: unknown): boolean {
  if (!isRecord(v)) return false;
  return [v.command, v.bash, v.powershell].some(
    (c) => typeof c === "string" && isPostGateCommand(c),
  );
}

/** Add/replace our entry in `doc.hooks[event]`, keeping every other entry. */
function mergeHookList(
  doc: Record<string, unknown>,
  event: string,
  entry: unknown,
  mine: (v: unknown) => boolean,
  force: boolean,
): Merge {
  const hooks = child(doc, "hooks");
  const list = Array.isArray(hooks[event]) ? (hooks[event] as unknown[]) : [];
  hooks[event] = list;
  const i = list.findIndex(mine);
  if (i >= 0 && !force) return "present";
  if (i >= 0) {
    list[i] = entry;
    return "replaced";
  }
  list.push(entry);
  return "added";
}

type Editor = (doc: Record<string, unknown>, force: boolean) => Merge;

/** A PreToolUse entry that is ours and not the post check (a pre list never holds `--post`). */
function isPreGateEntry(v: unknown): boolean {
  return isAxiomGateEntry(v) && !isAxiomPostEntry(v);
}

function claudeEditor(entry: unknown, post: boolean): Editor {
  return (doc, force) =>
    combine([
      mergeHookList(doc, "PreToolUse", entry, isPreGateEntry, force),
      ...(post
        ? [mergeHookList(doc, "PostToolUse", CLAUDE_POST_HOOK_ENTRY, isAxiomPostEntry, force)]
        : []),
    ]);
}

/** Merge the first entry of each `fresh.hooks[event]` into the target doc (flat hook shape). */
function flatEditor(fresh: Record<string, unknown>, events: readonly string[]): Editor {
  const freshHooks = fresh.hooks as Record<string, unknown[]>;
  return (doc, force) =>
    combine(events.map((e) => mergeHookList(doc, e, freshHooks[e]?.[0], isFlatGateEntry, force)));
}

export interface HarnessWiring {
  bin: GateBin;
  daemon: boolean;
  /** Write PostToolUse entries (S-1205) — false when the global bin predates `gate --post`. */
  post: boolean;
}

async function wireCursor(w: Writer, wire: HarnessWiring): Promise<void> {
  const fresh = cursorHooks(wire.bin);
  const events = ["preToolUse", "beforeShellExecution"];
  await w.mergeJson(
    INIT_FILES.cursorHooks,
    () => fresh,
    (doc, force) => {
      const r = flatEditor(fresh, events)(doc, force);
      if (doc.version === undefined) doc.version = 1;
      return r;
    },
  );
  await w.mergeJson(
    INIT_FILES.cursorMcp,
    () => ({ mcpServers: { axiom: CURSOR_MCP_ENTRY } }),
    (doc, force) => mergeServer(doc, "mcpServers", CURSOR_MCP_ENTRY, force),
  );
}

async function wireWindsurf(w: Writer, root: string, wire: HarnessWiring): Promise<string> {
  const rel = (await isDir(root, ".devin")) ? INIT_FILES.devinHooks : INIT_FILES.windsurfHooks;
  const fresh = windsurfHooks(wire.bin);
  await w.mergeJson(rel, () => fresh, flatEditor(fresh, WINDSURF_EVENTS));
  return rel;
}

async function wireCodex(w: Writer, wire: HarnessWiring): Promise<void> {
  const entry = codexHookEntry(wire.bin);
  const post = codexPostHookEntry();
  await w.mergeJson(
    INIT_FILES.codexHooks,
    () => ({
      hooks: wire.post ? { PreToolUse: [entry], PostToolUse: [post] } : { PreToolUse: [entry] },
    }),
    (doc, force) =>
      combine([
        mergeHookList(doc, "PreToolUse", entry, isPreGateEntry, force),
        ...(wire.post ? [mergeHookList(doc, "PostToolUse", post, isAxiomPostEntry, force)] : []),
      ]),
  );
  await w.appendBlock(INIT_FILES.codexConfig, /^\s*\[mcp_servers\.axiom\]\s*$/m, CODEX_MCP_TOML);
}

async function wireGemini(w: Writer, wire: HarnessWiring): Promise<void> {
  const entry = geminiHookEntry(wire.bin);
  await w.mergeJson(
    INIT_FILES.geminiSettings,
    () => ({ hooks: { BeforeTool: [entry] }, mcpServers: { axiom: PROJECT_MCP_ENTRY } }),
    (doc, force) =>
      combine([
        mergeHookList(doc, "BeforeTool", entry, isAxiomGateEntry, force),
        mergeServer(doc, "mcpServers", PROJECT_MCP_ENTRY, force),
      ]),
  );
}

async function wireJunie(w: Writer): Promise<void> {
  await w.mergeJson(
    INIT_FILES.junieMcp,
    () => ({ mcpServers: { axiom: PROJECT_MCP_ENTRY } }),
    (doc, force) => mergeServer(doc, "mcpServers", PROJECT_MCP_ENTRY, force),
  );
  await w.appendBlock(INIT_FILES.junieGuidelines, /^<!-- axiom -->\s*$/m, JUNIE_GUIDELINES_BLOCK);
}

async function wireCline(w: Writer, wire: HarnessWiring): Promise<void> {
  await w.owned(INIT_FILES.clineHook, clineHookSh(wire.bin), "0755");
  await w.owned(INIT_FILES.clineHookPs1, clineHookPs1(wire.bin));
}

async function wireKiro(w: Writer, wire: HarnessWiring): Promise<void> {
  await w.owned(INIT_FILES.kiroHook, json(kiroHooks(wire.bin)));
}

async function wireOpencode(w: Writer): Promise<void> {
  await w.owned(INIT_FILES.opencodePlugin, OPENCODE_PLUGIN);
}

function checkProfileName(profile: string): void {
  if (!ProfileNameSchema.safeParse(profile).success || BUILTIN_PROFILE_NAMES.has(profile)) {
    throw new AxiomError(
      "ERR_INVALID_PROFILE",
      `profile name must match ^[a-z0-9][a-z0-9._-]{0,63}$ and not be a builtin: ${profile}`,
      { details: { profile } },
    );
  }
}

export async function runInit(opts: InitOptions): Promise<InitResult> {
  if (opts.managed !== undefined) return runManaged(opts, opts.managed.out);
  // realpath first: resolveContained compares against realpaths (CI: /var → /private/var, RUNNER~1).
  const root = await realDir(path.resolve(opts.root), "ERR_ROOT_NOT_DIR");
  const harnesses = await detectHarnesses(root, opts.harness ?? "auto");
  const profile = opts.profileName ?? profileNameFor(root);
  checkProfileName(profile);
  if (opts.upgrade === true) return runUpgrade(opts, root, harnesses, profile);
  const w = new Writer(root, opts.force === true, opts.dryRun === true);
  const notes: string[] = [];
  const daemon = opts.daemon === true;
  // D-51/A3-3: `--daemon` prefers the native thin client, but only AFTER it answers a canned call.
  // A bare `axiom-hook` is not on PATH after an npm install, and wiring it denied every tool call
  // while doctor stayed green; a client that cannot answer now falls back to the node gate.
  let bin: GateBin = "axiom";
  if (daemon) {
    const native = await (opts.resolveHookBin ?? resolveHookBin)();
    const test =
      native === undefined
        ? undefined
        : await (opts.hookSelfTest ?? ((b: HookBin) => selfTestHook(b, { cwd: root })))(native);
    if (native !== undefined && test?.ok === true) {
      bin = native.path;
      notes.push(
        `--daemon: native hook client (${native.path}) answered its self-test in ${Math.round(test.ms ?? 0)} ms`,
      );
    } else {
      notes.push(
        native === undefined
          ? "--daemon: no native hook client installed; wiring the node client instead (still fast enough with the daemon up)"
          : `--daemon: the native client at ${native.path} failed its self-test (${test?.reason ?? "unknown"}); wiring the node client instead`,
      );
    }
  }
  const wire: HarnessWiring = { bin, daemon, post: true };
  const has = (h: HarnessName) => harnesses.includes(h);

  await w.mergeJson(INIT_FILES.mcp, () => ({ servers: { axiom: MCP_SERVER_ENTRY } }), mergeMcp);
  if (has("copilot") || has("vscode")) {
    // The command is `wire.bin` (the self-test's verdict), not the raw `--daemon` flag: wiring a
    // bare `axiom-hook` that npm never puts on PATH denies every tool call (A3-3).
    const text = json(copilotHook(wire.bin));
    if (await isLegacyExecHook(path.join(root, INIT_FILES.copilotHook))) {
      await w.replaceOwned(
        INIT_FILES.copilotHook,
        text,
        "migrated exec-only hook (VS Code ignored it)",
      );
    } else {
      await w.owned(INIT_FILES.copilotHook, text);
    }
  }
  if (has("claude")) {
    const entry = daemon ? CLAUDE_HTTP_HOOK_ENTRY : CLAUDE_HOOK_ENTRY;
    await w.mergeJson(
      INIT_FILES.claudeSettings,
      () => ({ hooks: { PreToolUse: [entry], PostToolUse: [CLAUDE_POST_HOOK_ENTRY] } }),
      claudeEditor(entry, wire.post),
    );
  }
  if (has("codex")) {
    await wireCodex(w, wire);
    notes.push(
      "codex: project hooks in .codex/hooks.json run only after you trust the project and review them via /hooks",
    );
  }
  if (has("cursor")) {
    await wireCursor(w, wire);
    if (has("claude")) {
      notes.push(
        "cursor: Cursor also runs Claude hooks from .claude/settings.json — the gate runs twice per write (harmless, slower)",
      );
    }
  }
  if (has("windsurf")) {
    const rel = await wireWindsurf(w, root, wire);
    notes.push(
      `windsurf: hooks in ${rel} do not load in Restricted Mode; MCP is user-level only — add "axiom" to %APPDATA%\\devin\\mcp_config.json (Windows) or ~/.config/devin/mcp_config.json`,
    );
  }
  if (has("gemini")) await wireGemini(w, wire);
  if (has("junie")) {
    await wireJunie(w);
    notes.push(
      `junie: hooks run only in Junie CLI and only from the USER config ~/.junie/config.json (the IDE plugin runs none) — merge ${JSON.stringify(junieUserHooks(wire.bin, root))}`,
    );
  }
  if (has("cline")) {
    await wireCline(w, wire);
    notes.push(
      'cline: tick "Enable Hooks" in Cline settings; Cline has no project MCP file — add "axiom" in the Cline MCP settings',
    );
  }
  if (has("kiro")) {
    await wireKiro(w, wire);
    notes.push(
      `kiro: ${INIT_FILES.kiroHook} gates the write, shell and MCP tool categories (PreToolUse blocks on any non-zero exit, so a crashed gate blocks too); add "axiom" to .kiro/settings/mcp.json by hand`,
    );
  }
  if (has("opencode")) {
    await wireOpencode(w);
    notes.push(
      `opencode: ${INIT_FILES.opencodePlugin} runs \`axiom gate --format claude\` before every tool and throws on deny (15 s timeout = deny); add "axiom" under "mcp" in opencode.json by hand`,
    );
  }
  if (opts.user === true) {
    // Machine-wide install: the wiring and the policy live under this home, so there is no repo
    // profile to write and no .gitignore to touch. An end-user skill drives setup/explain/undo.
    await w.owned(USER_SKILL, USER_SKILL_MD);
    notes.push(
      "user-level: AXIOM gates every repository under this home; the policy is ~/.axiom/gate-profile.json",
    );
  } else {
    await w.owned(`.axiom/profiles/${profile}.json`, json(repoProfile(profile)));
  }
  await w.owned(INIT_FILES.gateProfile, json(presetGateProfile(opts.preset)));
  if (opts.user !== true) {
    await w.appendLines(INIT_FILES.gitignore, GITIGNORE_LINES);
  }
  if (opts.user !== true && (await gitignoreHidesPolicy(root))) {
    notes.push(
      ".gitignore also ignores the whole .axiom/ directory (`.axiom/` or `/.axiom`): git cannot re-include files under an ignored directory, so .axiom/profiles/ and .axiom/gate-profile.json stay untracked — remove that line (`.axiom/*` keeps the state ignored)",
    );
  }
  if (opts.user !== true && !(await exists(root, ".git")))
    notes.push("no .git here: root discovery in the gate uses cwd");
  if (daemon) {
    notes.push(
      `daemon: start it with \`axiom serve --hook --root ${path.dirname(root)}\`; axiom-hook falls back to an in-process \`axiom gate\` when the daemon is down`,
    );
    if (has("claude")) {
      notes.push(
        "daemon: the Claude http hook has onFailure: block — every Claude write is denied while the daemon is down",
      );
    }
  } else {
    notes.push("hooks call the global bin: npm install -g @codai/axiom-mcp (never npx in a hook)");
  }
  return finish(w, { root, harnesses, profile, files: w.files, notes }, opts);
}

/** Attach the dry-run diff (and its note) when nothing was written. */
function finish(w: Writer, r: InitResult, opts: InitOptions): InitResult {
  if (opts.dryRun !== true) return r;
  return {
    ...r,
    notes: [
      ...r.notes,
      "dry run: nothing was written; the diff shows every change init would make",
    ],
    diff: w.diff(),
  };
}

/** I-19 `axiom init --dry-run`: the same computation as {@link runInit}, nothing written. */
export function initDryRun(opts: Omit<InitOptions, "dryRun">): Promise<InitResult> {
  return runInit({ ...opts, dryRun: true });
}

// ------------------------------------------------------------- upgrade (S-1204) --

/** `axiom gate` / `axiom.cmd gate` (pre-tool only) → the daemon thin client. */
export function toDaemonCommand(cmd: string): string {
  if (!GATE_COMMAND_RE.test(cmd) || isPostGateCommand(cmd)) return cmd;
  return cmd
    .replace(/(^|[\s"'&(])axiom\.cmd(?=\s+gate\b)/g, "$1axiom-hook.exe")
    .replace(/(^|[\s"'&(])axiom(?=\s+gate\b)/g, "$1axiom-hook");
}

/** `npx -y @codai/axiom-mcp@2 mcp --root X` args → `["mcp", "--root", X]`; undefined = not ours. */
export function npxMcpArgs(command: unknown, args: unknown): string[] | undefined {
  if (command !== "npx" || !Array.isArray(args)) return undefined;
  if (!args.every((a): a is string => typeof a === "string")) return undefined;
  const i = args.findIndex((a) => AXIOM_PKG_RE.test(a));
  if (i < 0) return undefined;
  const rest = args.slice(i + 1);
  return rest[0] === "mcp" ? rest : undefined;
}

function upgradeMcpEntry(
  doc: Record<string, unknown>,
  key: "servers" | "mcpServers",
  binPresent: boolean,
  skipped: { npx: boolean },
): string[] {
  const servers = doc[key];
  if (!isRecord(servers)) return [];
  const entry = servers.axiom;
  if (!isRecord(entry)) return [];
  const rest = npxMcpArgs(entry.command, entry.args);
  if (rest === undefined) return [];
  if (!binPresent) {
    // No global bin to point at: keep npx, but move a stale spec forward to THIS major (A3-2).
    // Leaving `@2` in place is what made `--upgrade` a silent no-op on an old wiring.
    const args: unknown[] = Array.isArray(entry.args) ? entry.args : [];
    const at = args.findIndex((a) => typeof a === "string" && AXIOM_PKG_RE.test(a));
    const spec = axiomMcpSpec();
    if (at >= 0 && args[at] !== spec) {
      const next = [...args];
      next[at] = spec;
      entry.args = next;
      return [`${key}.axiom: npx spec -> ${spec}`];
    }
    skipped.npx = true;
    return [];
  }
  entry.command = "axiom";
  entry.args = rest;
  return [`${key}.axiom: npx → global axiom bin`];
}

/** `[mcp_servers.axiom]` in TOML: `command = "npx"` + `args = [... @codai/axiom-mcp ...]` → global bin. */
export function upgradeCodexToml(text: string): { text: string; reasons: string[] } {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^\s*\[mcp_servers\.axiom\]\s*$/.test(l));
  if (start < 0) return { text, reasons: [] };
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\s*\[/.test(lines[i] ?? "")) {
      end = i;
      break;
    }
  }
  const cmdAt = lines.findIndex(
    (l, i) => i > start && i < end && /^\s*command\s*=\s*"npx"\s*$/.test(l),
  );
  const argsAt = lines.findIndex(
    (l, i) => i > start && i < end && /^\s*args\s*=\s*\[.*\]\s*$/.test(l),
  );
  if (cmdAt < 0 || argsAt < 0) return { text, reasons: [] };
  const strs = [...(lines[argsAt] ?? "").matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1] ?? "");
  const rest = npxMcpArgs("npx", strs);
  if (rest === undefined) return { text, reasons: [] };
  lines[cmdAt] = 'command = "axiom"';
  lines[argsAt] = `args = [${rest.map((a) => JSON.stringify(a)).join(", ")}]`;
  return { text: lines.join(eol), reasons: ["[mcp_servers.axiom]: npx → global axiom bin"] };
}

/** Rewrite every pre-tool gate command of a flat/Copilot entry (`command`, `bash`, `powershell`). */
function daemonizeFields(entry: Record<string, unknown>, fields: readonly string[]): boolean {
  let changed = false;
  for (const f of fields) {
    const v = entry[f];
    if (typeof v !== "string") continue;
    const next = toDaemonCommand(v);
    if (next !== v) {
      entry[f] = next;
      changed = true;
    }
  }
  return changed;
}

function hookArray(doc: Record<string, unknown>, event: string): unknown[] {
  const hooks = doc.hooks;
  if (!isRecord(hooks)) return [];
  const list = hooks[event];
  return Array.isArray(list) ? list : [];
}

/** Nested entries (`{matcher, hooks:[{command…}]}`): switch the gate commands to axiom-hook. */
function daemonizeNested(doc: Record<string, unknown>, event: string): boolean {
  let changed = false;
  for (const e of hookArray(doc, event)) {
    if (!isPreGateEntry(e) || !isRecord(e) || !Array.isArray(e.hooks)) continue;
    for (const h of e.hooks) {
      if (isRecord(h) && daemonizeFields(h, ["command", "commandWindows", "command_windows"])) {
        changed = true;
      }
    }
  }
  return changed;
}

/** Claude: a command-hook gate entry → the daemon HTTP hook entry (same position). */
function daemonizeClaude(doc: Record<string, unknown>): boolean {
  const list = hookArray(doc, "PreToolUse");
  let changed = false;
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    if (!isPreGateEntry(e) || !isRecord(e) || !Array.isArray(e.hooks)) continue;
    const hasCommand = e.hooks.some((h) => isRecord(h) && typeof h.command === "string");
    if (!hasCommand) continue;
    list[i] = CLAUDE_HTTP_HOOK_ENTRY;
    changed = true;
  }
  return changed;
}

function hasPreGate(doc: Record<string, unknown>, event: string): boolean {
  return hookArray(doc, event).some(isPreGateEntry);
}

/** Push `entry` to `doc.hooks[event]` when no entry there is `mine`; true when added. */
function addIfMissing(
  doc: Record<string, unknown>,
  event: string,
  entry: unknown,
  mine: (v: unknown) => boolean,
): boolean {
  return mergeHookList(doc, event, entry, mine, false) === "added";
}

interface UpgradeContext {
  binPresent: boolean;
  steerOk: boolean;
  postOk: boolean;
  daemonUp: boolean;
  skipped: { npx: boolean };
}

function upgradeCopilotDoc(doc: Record<string, unknown>, ctx: UpgradeContext): string[] {
  const reasons: string[] = [];
  if (ctx.daemonUp) {
    let changed = false;
    for (const e of hookArray(doc, "preToolUse")) {
      if (isRecord(e) && !isCopilotPostEntry(e)) {
        if (daemonizeFields(e, ["command", "bash", "powershell"])) changed = true;
      }
    }
    if (changed) reasons.push("preToolUse: axiom → axiom-hook (daemon running)");
  }
  const pre = hookArray(doc, "preToolUse").some(
    (e) =>
      isRecord(e) &&
      [e.command, e.bash, e.powershell].some(
        (c) => typeof c === "string" && GATE_COMMAND_RE.test(c),
      ),
  );
  if (
    ctx.postOk &&
    pre &&
    addIfMissing(doc, "postToolUse", COPILOT_POST_ENTRY, isCopilotPostEntry)
  ) {
    reasons.push("added postToolUse post-write check");
  }
  return reasons;
}

function upgradeNestedDoc(
  doc: Record<string, unknown>,
  ctx: UpgradeContext,
  opts: { pre: string; post?: { event: string; entry: unknown }; claude?: boolean },
): string[] {
  const reasons: string[] = [];
  if (ctx.daemonUp) {
    const changed = opts.claude === true ? daemonizeClaude(doc) : daemonizeNested(doc, opts.pre);
    if (changed) {
      reasons.push(
        opts.claude === true
          ? `${opts.pre}: gate command → daemon http hook`
          : `${opts.pre}: axiom → axiom-hook (daemon running)`,
      );
    }
  }
  if (
    opts.post !== undefined &&
    ctx.postOk &&
    hasPreGate(doc, opts.pre) &&
    addIfMissing(doc, opts.post.event, opts.post.entry, isAxiomPostEntry)
  ) {
    reasons.push(`added ${opts.post.event} post-write check`);
  }
  return reasons;
}

function upgradeFlatDoc(
  doc: Record<string, unknown>,
  ctx: UpgradeContext,
  events: readonly string[],
): string[] {
  if (!ctx.daemonUp) return [];
  let changed = false;
  for (const ev of events) {
    for (const e of hookArray(doc, ev)) {
      if (isFlatGateEntry(e) && isRecord(e) && daemonizeFields(e, ["command", "powershell"])) {
        changed = true;
      }
    }
  }
  return changed ? [`${events.join(", ")}: axiom → axiom-hook (daemon running)`] : [];
}

function upgradeGateProfile(doc: Record<string, unknown>, ctx: UpgradeContext): string[] {
  if (!ctx.steerOk) return [];
  const reasons: string[] = [];
  if (doc.record === undefined) {
    doc.record = true;
    reasons.push("record: true");
  }
  if (doc.steer === undefined) {
    doc.steer = "hint";
    reasons.push('steer: "hint"');
  }
  return reasons;
}

async function runUpgrade(
  opts: InitOptions,
  root: string,
  harnesses: HarnessName[],
  profile: string,
): Promise<InitResult> {
  const bin = await (opts.locateBin ?? defaultBinLocator())();
  const daemonUp = await (opts.daemonRunning ?? defaultDaemonRunning())();
  const ctx: UpgradeContext = {
    binPresent: bin !== undefined,
    steerOk: binAtLeast(bin, STEER_MIN_VERSION),
    postOk: binAtLeast(bin, POST_MIN_VERSION),
    daemonUp,
    skipped: { npx: false },
  };
  const w = new Writer(root, false, opts.dryRun === true);
  const notes: string[] = [];

  await w.upgradeJson(INIT_FILES.mcp, (doc) =>
    upgradeMcpEntry(doc, "servers", ctx.binPresent, ctx.skipped),
  );
  const copilotAbs = path.join(root, INIT_FILES.copilotHook);
  if (await isLegacyExecHook(copilotAbs)) {
    const doc = copilotHook(daemonUp ? "axiom-hook" : "axiom");
    if (!ctx.postOk) delete (doc.hooks as Record<string, unknown>).postToolUse;
    await w.replaceOwned(
      INIT_FILES.copilotHook,
      json(doc),
      "migrated exec-only hook (VS Code ignored it)",
    );
  } else {
    await w.upgradeJson(INIT_FILES.copilotHook, (doc) => upgradeCopilotDoc(doc, ctx));
  }
  await w.upgradeJson(INIT_FILES.claudeSettings, (doc) =>
    upgradeNestedDoc(doc, ctx, {
      pre: "PreToolUse",
      post: { event: "PostToolUse", entry: CLAUDE_POST_HOOK_ENTRY },
      claude: true,
    }),
  );
  await w.upgradeJson(INIT_FILES.codexHooks, (doc) =>
    upgradeNestedDoc(doc, ctx, {
      pre: "PreToolUse",
      post: { event: "PostToolUse", entry: codexPostHookEntry() },
    }),
  );
  if (ctx.binPresent) {
    await w.upgradeText(INIT_FILES.codexConfig, upgradeCodexToml);
  } else if (
    (await readOrUndefined(path.join(root, INIT_FILES.codexConfig)))?.includes("axiom-mcp")
  ) {
    ctx.skipped.npx = true;
  }
  await w.upgradeJson(INIT_FILES.cursorHooks, (doc) =>
    upgradeFlatDoc(doc, ctx, ["preToolUse", "beforeShellExecution"]),
  );
  await w.upgradeJson(INIT_FILES.cursorMcp, (doc) =>
    upgradeMcpEntry(doc, "mcpServers", ctx.binPresent, ctx.skipped),
  );
  for (const rel of [INIT_FILES.devinHooks, INIT_FILES.windsurfHooks]) {
    await w.upgradeJson(rel, (doc) => upgradeFlatDoc(doc, ctx, WINDSURF_EVENTS));
  }
  await w.upgradeJson(INIT_FILES.geminiSettings, (doc) => [
    ...upgradeNestedDoc(doc, ctx, { pre: "BeforeTool" }),
    ...upgradeMcpEntry(doc, "mcpServers", ctx.binPresent, ctx.skipped),
  ]);
  await w.upgradeJson(INIT_FILES.junieMcp, (doc) =>
    upgradeMcpEntry(doc, "mcpServers", ctx.binPresent, ctx.skipped),
  );
  if (daemonUp) {
    const swap = (from: string, to: string) => (text: string) =>
      text === from
        ? { text: to, reasons: ["axiom → axiom-hook (daemon running)"] }
        : { text, reasons: [] };
    await w.upgradeText(
      INIT_FILES.clineHook,
      swap(clineHookSh("axiom"), clineHookSh("axiom-hook")),
    );
    await w.upgradeText(
      INIT_FILES.clineHookPs1,
      swap(clineHookPs1("axiom"), clineHookPs1("axiom-hook")),
    );
  }
  await w.upgradeJson(INIT_FILES.gateProfile, (doc) => upgradeGateProfile(doc, ctx));

  if (bin === undefined) {
    notes.push(
      "upgrade: global axiom not on PATH — gate profile keys, PostToolUse wiring and npx → bin MCP entries were left alone (npm install -g @codai/axiom-mcp)",
    );
  } else {
    if (!ctx.steerOk) {
      notes.push(
        `upgrade: global axiom ${bin.version ?? "(version unknown)"} < ${STEER_MIN_VERSION} — gate profile keys left alone (an older gate rejects them)`,
      );
    }
    if (!ctx.postOk) {
      notes.push(
        `upgrade: global axiom ${bin.version ?? "(version unknown)"} < ${POST_MIN_VERSION} — PostToolUse wiring not added (an older gate rejects --post)`,
      );
    }
  }
  if (ctx.skipped.npx) {
    notes.push("upgrade: MCP entries kept on npx (no global axiom bin to switch to)");
  }
  if (!daemonUp) {
    notes.push("upgrade: no resident daemon answering — hook commands keep the axiom bin");
  }
  return finish(w, { root, harnesses, profile, files: w.files, notes }, opts);
}

// ------------------------------------------------------------- managed (S-1207) --

/** Files `--managed` writes under `--out`, relative POSIX paths. */
export const MANAGED_FILES = {
  claude: "claude-code/managed-settings.json",
  codex: "codex/requirements.toml",
  cursor: "cursor/hooks.json",
  copilot: "github-copilot/policy.d/axiom-gate.json",
  vscode: "vscode/POLICY.md",
} as const;

/**
 * Claude Code managed settings: the gate hooks with `onFailure: "block"`, and
 * `allowManagedHooksOnly` so user/project hooks cannot shadow or replace them. `disableAllHooks`
 * is deliberately absent (it would switch the gate off too).
 */
export function claudeManagedSettings(): Record<string, unknown> {
  return {
    allowManagedHooksOnly: true,
    hooks: { PreToolUse: [CLAUDE_HOOK_ENTRY], PostToolUse: [CLAUDE_POST_HOOK_ENTRY] },
  };
}

/** Codex `requirements.toml`: pinned hooks feature, managed-only hooks, the gate, no `never` approvals. */
export function codexRequirementsToml(): string {
  const tomlStr = (s: string) => `'${s}'`;
  const hook = (event: string, command: string, windows: string, status: string) => [
    "",
    `[[hooks.${event}]]`,
    `matcher = ${JSON.stringify(CODEX_MATCHER)}`,
    "",
    `[[hooks.${event}.hooks]]`,
    'type = "command"',
    `command = ${JSON.stringify(command)}`,
    `command_windows = ${tomlStr(windows)}`,
    "timeout = 10",
    `statusMessage = ${JSON.stringify(status)}`,
  ];
  return [
    "# AXIOM managed Codex requirements (axiom init --managed).",
    "# Install: /etc/codex/requirements.toml (Linux, macOS) or %ProgramData%\\OpenAI\\Codex\\requirements.toml (Windows).",
    "# The hooks call the global `axiom` bin on PATH (npm install -g @codai/axiom-mcp).",
    'allowed_approval_policies = ["untrusted", "on-request"]',
    "allow_managed_hooks_only = true",
    "",
    "[features]",
    "hooks = true",
    "",
    "[hooks]",
    "# Directory your endpoint tooling installs hook scripts into (Codex requires one); AXIOM itself needs none.",
    'managed_dir = "/etc/codex/hooks"',
    "windows_managed_dir = 'C:\\ProgramData\\OpenAI\\Codex\\hooks'",
    ...hook(
      "PreToolUse",
      gateCommand("axiom", "codex"),
      gateCommandWindows("axiom", "codex"),
      "AXIOM gate",
    ),
    ...hook(
      "PostToolUse",
      gatePostCommand("codex"),
      gatePostCommandWindows("codex"),
      "AXIOM post-write check",
    ),
    "",
  ].join("\n");
}

export const VSCODE_POLICY_MD = [
  "# AXIOM — VS Code organisation policy (axiom init --managed)",
  "",
  "VS Code reads these through its enterprise policy channel (Group Policy / ADMX on Windows,",
  "configuration profiles on macOS, JSON policy on Linux) — see",
  "https://code.visualstudio.com/docs/enterprise/manage-ai-settings.",
  "",
  "| Policy | Value | Why |",
  "|---|---|---|",
  "| `ChatHooks` (`chat.useHooks`) | `true` | agent hooks must stay on — the AXIOM gate is a PreToolUse hook |",
  "| `ChatToolsAutoApprove` (`chat.tools.global.autoApprove`) | `false` | no global auto-approval of tool calls |",
  "| `ChatToolsTerminalEnableAutoApprove` | `false` | terminal commands keep their confirmation |",
  "| `ChatAllowManagedHooksOnly` | `true` only together with a managed AXIOM hook | otherwise it also disables the repo's `.github/hooks/axiom-gate.json` |",
  "",
  "VS Code Local hooks have no fail-closed switch: a timeout, a crash or an exit code other than",
  "0/2 is a non-blocking warning. Keep the gate fast (`axiom init --daemon`) and run `axiom doctor`.",
  "",
  "`github-copilot/policy.d/axiom-gate.json` (written next to this file) is the same hook document",
  "for Copilot policy hooks: `/etc/github-copilot/policy.d/` (POSIX, root-owned, not group/world",
  "writable) or `C:\\ProgramData\\GitHub\\Copilot\\policy.d\\` (Windows). Copilot applies policy",
  "hooks to the CLI / SDK harness, not to VS Code Local sessions; timeouts still fail open.",
  "",
].join("\n");

async function runManaged(opts: InitOptions, out: string): Promise<InitResult> {
  const abs = path.resolve(out);
  const dry = opts.dryRun === true;
  const missing =
    dry &&
    !(await stat(abs).then(
      (s) => s.isDirectory(),
      () => false,
    ));
  if (!dry) await mkdir(abs, { recursive: true });
  const root = missing ? abs : await realDir(abs, "ERR_ROOT_NOT_DIR");
  const w = new Writer(root, opts.force === true, dry);
  const copilot = copilotHook("axiom");
  const files: [string, string][] = [
    [MANAGED_FILES.claude, json(claudeManagedSettings())],
    [MANAGED_FILES.codex, codexRequirementsToml()],
    [MANAGED_FILES.cursor, json(cursorHooks("axiom"))],
    [MANAGED_FILES.copilot, json(copilot)],
    [MANAGED_FILES.vscode, VSCODE_POLICY_MD],
  ];
  for (const [rel, text] of files) {
    if (missing) w.planCreate(rel, text);
    else await w.owned(rel, text);
  }
  const notes = [
    `claude: install ${MANAGED_FILES.claude} as managed-settings.json in /Library/Application Support/ClaudeCode/ (macOS), /etc/claude-code/ (Linux/WSL) or C:\\Program Files\\ClaudeCode\\ (Windows — C:\\ProgramData\\ClaudeCode is no longer read)`,
    `codex: install ${MANAGED_FILES.codex} as /etc/codex/requirements.toml (Linux/macOS) or %ProgramData%\\OpenAI\\Codex\\requirements.toml (Windows)`,
    `cursor: install ${MANAGED_FILES.cursor} as /Library/Application Support/Cursor/hooks.json (macOS), /etc/cursor/hooks.json (Linux/WSL) or C:\\ProgramData\\Cursor\\hooks.json (Windows)`,
    `copilot: install ${MANAGED_FILES.copilot} into /etc/github-copilot/policy.d/ (POSIX, root-owned) or C:\\ProgramData\\GitHub\\Copilot\\policy.d\\ (Windows)`,
    `vscode: ${MANAGED_FILES.vscode} lists the organisation policies to set (ChatHooks, ChatToolsAutoApprove, …)`,
    "every managed hook calls the global bin: npm install -g @codai/axiom-mcp on each machine",
  ];
  const harnesses: HarnessName[] = ["claude", "codex", "cursor", "copilot", "vscode"];
  return finish(w, { root, harnesses, profile: "", files: w.files, notes }, opts);
}
