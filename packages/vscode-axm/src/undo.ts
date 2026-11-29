/**
 * Undo-session helpers for the `AXIOM: Undo a session` command (S-1423). Pure: it builds the CLI
 * argument vectors and decodes the JSON the CLI prints, so it is unit-tested without spawning.
 *
 * The command wraps the CLI: `axiom journal sessions --json` lists them (`listUndoSessions` in
 * `@codai/axiom-mcp`), and `axiom journal undo --session <id> --root <dir>` restores one.
 */

/** One undo session as `axiom journal sessions --json` reports it. */
export interface UndoSession {
  session: string;
  agentId: string;
  first: string;
  last: string;
  files: number;
}

function asString(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

/** `axiom journal sessions --json --root <dir>`. */
export function journalSessionsArgs(root: string): string[] {
  return ["journal", "sessions", "--json", "--root", root];
}

/** `axiom journal undo --session <id> --root <dir>` (plus `--dry-run` when asked). */
export function journalUndoArgs(root: string, session: string, dryRun = false): string[] {
  const args = ["journal", "undo", "--session", session, "--root", root];
  if (dryRun) args.push("--dry-run");
  return args;
}

/** Decode `{ root, sessions: [...] }` (or a bare array) into rows, skipping malformed entries. */
export function parseUndoSessions(json: unknown): UndoSession[] {
  const list = Array.isArray(json)
    ? json
    : typeof json === "object" &&
        json !== null &&
        Array.isArray((json as { sessions?: unknown }).sessions)
      ? (json as { sessions: unknown[] }).sessions
      : [];
  const out: UndoSession[] = [];
  for (const item of list) {
    if (typeof item !== "object" || item === null) continue;
    const o = item as Record<string, unknown>;
    const session = asString(o.session);
    const agentId = asString(o.agentId);
    const first = asString(o.first);
    const last = asString(o.last);
    if (
      session === undefined ||
      agentId === undefined ||
      first === undefined ||
      last === undefined
    ) {
      continue;
    }
    const files = typeof o.files === "number" ? o.files : 0;
    out.push({ session, agentId, first, last, files });
  }
  return out;
}

/** QuickPick label for a session, e.g. `claude:abc123  (12 files, 2026-11-29 08:12Z)`. */
export function sessionLabel(s: UndoSession): string {
  const when = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(s.last);
  const at = when === null ? s.last : `${when[1]} ${when[2]}Z`;
  return `${s.session}  (${s.files} file(s), ${at})`;
}

/** QuickPick detail line: the agent id. */
export function sessionDetail(s: UndoSession): string {
  return s.agentId;
}

/** One-line human summary of `axiom journal undo` JSON (`{ restored, conflicts, dryRun }`). */
export function formatUndoResult(json: unknown): string | undefined {
  if (typeof json !== "object" || json === null) return undefined;
  const o = json as Record<string, unknown>;
  if (typeof o.restored !== "number") return undefined;
  const conflicts = typeof o.conflicts === "number" ? o.conflicts : 0;
  const prefix = o.dryRun === true ? "would restore" : "restored";
  return `${prefix} ${o.restored} path(s), ${conflicts} conflict(s)`;
}
