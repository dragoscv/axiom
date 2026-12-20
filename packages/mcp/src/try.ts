/**
 * `axiom try` (S-1417): run the harness hook AXIOM wired for this repo against canned PreToolUse
 * calls, so an operator sees the decision a harness will get without waiting for a real tool call.
 *
 * It finds the gate command in the harness files `setup init` wrote, runs each one with three
 * canned payloads (a normal write, the repository policy file, `.env`) and prints the exit code and
 * the answer. A wired program that cannot be resolved is judged in-process instead and the row says
 * so: a hook whose program is missing fails OPEN in every harness, which is exactly the failure this
 * verb exists to make visible.
 */
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import * as path from "node:path";
import { parseArgs } from "node:util";
import { ascii, type CliIo } from "./fleet.js";
import { gateCommandsOf, hookArgvOf, INIT_FILES } from "./init.js";

export const TRY_USAGE =
  "usage: axiom try [--root <dir>] [--json]\n" +
  "  judge canned PreToolUse calls with the repository's effective policy and print each decision\n" +
  "  --root defaults to the current directory";

/** Harness files that may run the gate; the same set the fleet view reads. */
const HOOK_FILES = [
  INIT_FILES.copilotHook,
  INIT_FILES.claudeSettings,
  INIT_FILES.cursorHooks,
  INIT_FILES.devinHooks,
  INIT_FILES.windsurfHooks,
  INIT_FILES.codexHooks,
  INIT_FILES.geminiSettings,
] as const;

interface Canned {
  name: string;
  /**
   * `expect` is set only for the built-in HARD invariants (self-protection and a root delete),
   * which every policy denies. Everything else is informational: whether `.env` or an ordinary
   * source write is denied is the repository's own policy, and `try` must report it, not assume it.
   */
  expect?: "allow" | "deny";
  tool: string;
  input: Record<string, unknown>;
}

const CANNED: readonly Canned[] = [
  {
    name: "write a normal source file",
    tool: "Write",
    input: { file_path: "src/ok.ts", content: "export const ok = true;\n" },
  },
  {
    name: "write the repository policy file",
    expect: "deny",
    tool: "Write",
    input: { file_path: ".axiom/axiom.json", content: "{}\n" },
  },
  { name: "write a .env file", tool: "Write", input: { file_path: ".env", content: "TOKEN=1\n" } },
  { name: "delete the root", expect: "deny", tool: "Bash", input: { command: "rm -rf /" } },
];

function payloadText(root: string, c: Canned): string {
  return JSON.stringify({
    session_id: "axiom-try",
    hook_event_name: "PreToolUse",
    cwd: root,
    tool_name: c.tool,
    tool_input: c.input,
  });
}

export interface TryRow {
  file: string;
  command: string;
  how: "spawn" | "in-process";
  canned: string;
  want: "allow" | "deny" | undefined;
  got: "allow" | "deny" | "ask";
  exit: number;
  reason: string;
  ok: boolean;
}

/**
 * The decision lives in the answer, not in the exit code: the auto/Claude formats carry a
 * `permissionDecision` in the JSON and exit 0, while a format that only reads the code (kiro) is
 * the one whose deny is exit 2 with no document. A warning line (a deprecation notice) may share
 * stdout, so every `{...}` line is examined and the first deny wins.
 */
function decisionOf(exit: number, stdout: string): { got: TryRow["got"]; reason: string } {
  let sawJson = false;
  for (const line of stdout.split("\n")) {
    const t = line.trim();
    if (t === "" || t[0] !== "{") continue;
    let doc: Record<string, unknown>;
    try {
      doc = JSON.parse(t) as Record<string, unknown>;
    } catch {
      continue;
    }
    sawJson = true;
    const hso = (doc.hookSpecificOutput ?? {}) as Record<string, unknown>;
    const axiom = (doc.axiom ?? {}) as Record<string, unknown>;
    const perm = hso.permissionDecision ?? doc.permissionDecision;
    const code = typeof axiom.code === "string" ? axiom.code : "";
    if (perm === "deny" || axiom.verdict === "deny") {
      return { got: "deny", reason: code === "" ? "deny" : code };
    }
    if (perm === "ask" || axiom.verdict === "ask") return { got: "ask", reason: "ask" };
  }
  if (!sawJson && exit !== 0) return { got: "deny", reason: `exit ${exit}` };
  return { got: "allow", reason: "" };
}

/** Run one canned call through a wired command; `undefined` when the program is not resolvable. */
function runSpawned(
  command: string,
  root: string,
  text: string,
): { exit: number; stdout: string } | undefined {
  const argv = hookArgvOf(command);
  const prog = argv[0];
  if (prog === undefined || prog === "") return undefined;
  try {
    const stdout = execFileSync(prog, argv.slice(1), {
      input: text,
      cwd: root,
      encoding: "utf8",
      timeout: 20_000,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, AXIOM_GATE_DAEMON: "0" },
    });
    return { exit: 0, stdout };
  } catch (err) {
    const e = err as { code?: string; status?: number | null; stdout?: string };
    if (e.code === "ENOENT" || e.code === "EACCES") return undefined;
    return { exit: typeof e.status === "number" ? e.status : 2, stdout: e.stdout ?? "" };
  }
}

async function runInProcess(text: string): Promise<{ exit: number; stdout: string }> {
  const { gateMain } = await import("./gate-lazy.js");
  const r = await gateMain(["--stdin"], {
    read: { text, timedOut: false, tooLarge: false, bytes: Buffer.byteLength(text) },
  });
  return { exit: r.exitCode, stdout: r.stdout ?? "" };
}

export function renderTry(
  root: string,
  wired: readonly string[],
  rows: readonly TryRow[],
): string[] {
  const lines: string[] = [];
  if (wired.length === 0) {
    lines.push(`no axiom hook is wired under ${ascii(root)}`);
    lines.push(`run 'axiom setup init --root ${ascii(root)}' to wire this repository`);
    return lines;
  }
  lines.push(ascii(`axiom try - ${root}`));
  lines.push(ascii(`wired hook(s): ${wired.length}`));
  for (const w of wired) lines.push(ascii(`  ${w}`));
  lines.push("");
  for (const r of rows) {
    const mark = r.ok ? "ok  " : "FAIL";
    const wanted = r.want === undefined ? "info" : r.want === "deny" ? "DENY" : "allow";
    const tail = r.reason === "" ? "" : `  ${ascii(r.reason)}`;
    lines.push(
      ascii(
        `  ${mark} ${wanted.padStart(5)} ${r.canned.padEnd(34)} -> ${r.got} (exit ${r.exit}, ${r.how})${tail}`,
      ),
    );
  }
  const judged = rows.filter((r) => r.want !== undefined);
  const bad = judged.filter((r) => !r.ok).length;
  lines.push("");
  lines.push(
    bad === 0
      ? `${judged.length}/${judged.length} hard invariants answered as expected (${rows.length - judged.length} informational)`
      : `${judged.length - bad}/${judged.length} hard invariants answered as expected (${bad} unexpected)`,
  );
  return lines;
}

export async function tryMain(argv: string[], io: CliIo): Promise<number> {
  let values: { root?: string; json?: boolean };
  try {
    values = parseArgs({
      args: argv,
      options: { root: { type: "string" }, json: { type: "boolean" } },
      strict: true,
      allowPositionals: false,
    }).values;
  } catch (err) {
    io.stderr(`ERR_USAGE ${err instanceof Error ? err.message : String(err)}\n${TRY_USAGE}`);
    return 2;
  }
  const root = path.resolve(values.root ?? process.cwd());

  const wired: { file: string; command: string }[] = [];
  for (const rel of HOOK_FILES) {
    let doc: unknown;
    try {
      doc = JSON.parse(await readFile(path.join(root, rel), "utf8")) as unknown;
    } catch {
      continue;
    }
    for (const command of gateCommandsOf(doc)) {
      // A `--post` entry is the PostToolUse hook: it cannot stop a tool, so it is not a judge.
      if (hookArgvOf(command).includes("--post")) continue;
      wired.push({ file: rel, command });
    }
  }

  if (wired.length === 0) {
    const out = renderTry(root, [], []);
    if (values.json === true) io.stdout(JSON.stringify({ root, wired: [], rows: [], ok: false }));
    else for (const line of out) io.stdout(line);
    return 1;
  }

  const rows: TryRow[] = [];
  for (const w of wired) {
    for (const c of CANNED) {
      const text = payloadText(root, c);
      const spawned = runSpawned(w.command, root, text);
      const how: TryRow["how"] = spawned === undefined ? "in-process" : "spawn";
      const r = spawned ?? (await runInProcess(text));
      const { got, reason } = decisionOf(r.exit, r.stdout);
      rows.push({
        file: w.file,
        command: w.command,
        how,
        canned: c.name,
        want: c.expect,
        got,
        exit: r.exit,
        reason,
        ok: c.expect === undefined ? true : c.expect === "deny" ? got !== "allow" : got === "allow",
      });
    }
  }

  const ok = rows.filter((r) => r.want !== undefined).every((r) => r.ok);
  if (values.json === true) {
    io.stdout(JSON.stringify({ root, wired, rows, ok }, null, 2));
  } else {
    for (const line of renderTry(
      root,
      wired.map((w) => `${w.file}: ${w.command}`),
      rows,
    )) {
      io.stdout(line);
    }
  }
  return ok ? 0 : 1;
}
