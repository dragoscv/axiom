/**
 * Decision journal reader for the "AXIOM Decisions" tree view (S-1423). Pure parsing plus a thin
 * async file loader, so the whole model is unit-testable without the VS Code host.
 *
 * The journal is the same store `axiom` writes: `<root>/.axiom/decisions.jsonl` plus the rotated
 * months under `<root>/.axiom/decisions/<YYYY-MM>.jsonl` (see `packages/mcp/src/decisions.ts`).
 * A line that is malformed or of another shape is skipped, never thrown on.
 */
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

/** Root-relative path of the current journal file. */
export const DECISIONS_FILE = ".axiom/decisions.jsonl";
/** Root-relative directory holding the rotated `<YYYY-MM>.jsonl` months. */
export const DECISIONS_ARCHIVE_DIR = ".axiom/decisions";
/** Root-relative directory whose presence means "AXIOM is set up in this folder". */
export const AXIOM_DIR = ".axiom";

export type DecisionVerdict = "allow" | "deny" | "ask";

/** The fields the tree reads; the on-disk record carries more (see `DecisionRecord` in mcp). */
export interface DecisionRecord {
  id?: string;
  decided_at: string;
  agent_id: string;
  tool: string;
  decision: DecisionVerdict;
  code?: string;
  rule?: string;
  reason?: string;
  paths: string[];
  relaxed?: "warn" | "override";
  phase?: "pre" | "post";
  session?: string;
}

function asString(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

/**
 * One journal line → a `DecisionRecord`, or `undefined` when the line is not a well-formed
 * record. Tolerant on purpose: a partially written trailing line must not hide the rest.
 */
export function parseDecisionLine(line: string): DecisionRecord | undefined {
  const trimmed = line.trim();
  if (trimmed === "") return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const o = parsed as Record<string, unknown>;
  const decided_at = asString(o.decided_at);
  const agent_id = asString(o.agent_id);
  const tool = asString(o.tool);
  const decision = o.decision;
  if (
    decided_at === undefined ||
    agent_id === undefined ||
    tool === undefined ||
    (decision !== "allow" && decision !== "deny" && decision !== "ask")
  ) {
    return undefined;
  }
  const paths = Array.isArray(o.paths)
    ? o.paths.filter((p): p is string => typeof p === "string")
    : [];
  const rec: DecisionRecord = {
    decided_at,
    agent_id,
    tool,
    decision,
    paths,
  };
  const id = asString(o.id);
  const code = asString(o.code);
  const rule = asString(o.rule);
  const reason = asString(o.reason);
  const session = asString(o.session);
  if (id !== undefined) rec.id = id;
  if (code !== undefined) rec.code = code;
  if (rule !== undefined) rec.rule = rule;
  if (reason !== undefined) rec.reason = reason;
  if (session !== undefined) rec.session = session;
  if (o.relaxed === "warn" || o.relaxed === "override") rec.relaxed = o.relaxed;
  if (o.phase === "pre" || o.phase === "post") rec.phase = o.phase;
  return rec;
}

/** Every journal file of `root`, oldest first: rotated months, then the current file. */
export async function listDecisionFiles(root: string): Promise<{ name: string; abs: string }[]> {
  const out: { name: string; abs: string }[] = [];
  const dir = join(root, DECISIONS_ARCHIVE_DIR);
  let names: string[] = [];
  try {
    names = (await readdir(dir)).filter((n) => n.endsWith(".jsonl")).sort();
  } catch {
    names = [];
  }
  for (const n of names) out.push({ name: `${DECISIONS_ARCHIVE_DIR}/${n}`, abs: join(dir, n) });
  out.push({ name: DECISIONS_FILE, abs: join(root, DECISIONS_FILE) });
  return out;
}

/** Every well-formed record of `root`, in file order (rotated months first). */
export async function loadDecisions(root: string): Promise<DecisionRecord[]> {
  const out: DecisionRecord[] = [];
  for (const file of await listDecisionFiles(root)) {
    let text: string;
    try {
      text = await readFile(file.abs, "utf8");
    } catch {
      continue;
    }
    for (const line of text.split(/\r?\n/)) {
      const rec = parseDecisionLine(line);
      if (rec !== undefined) out.push(rec);
    }
  }
  return out;
}

/** True when `root` has an `.axiom` directory (AXIOM was set up there). */
export function isConfigured(root: string): boolean {
  return existsSync(join(root, AXIOM_DIR));
}

/** `2026-11-29T08:12:33.123Z` → `2026-11-29 08:12:33Z`. Deterministic, UTC, ASCII. */
export function formatDecisionTime(iso: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})/.exec(iso);
  return m === null ? iso : `${m[1]} ${m[2]}Z`;
}

/** The rule id, else the error code, else the verdict: what a decision "was about". */
export function decisionKey(rec: DecisionRecord): string {
  return rec.rule ?? rec.code ?? rec.decision;
}

/**
 * A decision row, host-free: `label` is the rule/code, `description` the tool and local time,
 * `tooltip` the detail. Newest first when rendered by `decisionRows`.
 */
export interface DecisionRow {
  id: string;
  label: string;
  description: string;
  tooltip: string;
  record: DecisionRecord;
}

function rowOf(rec: DecisionRecord, index: number): DecisionRow {
  const key = decisionKey(rec);
  const when = formatDecisionTime(rec.decided_at);
  const detail = [
    `${rec.decision}${rec.relaxed === undefined ? "" : ` (${rec.relaxed})`}`,
    `tool: ${rec.tool}`,
    `agent: ${rec.agent_id}`,
    `at: ${when}`,
    rec.phase === undefined ? undefined : `phase: ${rec.phase}`,
    rec.paths.length === 0 ? undefined : `paths: ${rec.paths.slice(0, 8).join(", ")}`,
    rec.reason === undefined ? undefined : `reason: ${rec.reason}`,
  ]
    .filter((l): l is string => l !== undefined)
    .join("\n");
  return {
    id: rec.id ?? `${index}:${rec.decided_at}:${rec.tool}`,
    label: key,
    description: `${rec.tool}  ${when}`,
    tooltip: detail,
    record: rec,
  };
}

/**
 * Journal records → tree rows, newest first (a stable tiebreak on the file order so equal
 * timestamps never reorder test runs). The journal is append-only, so "newest" = reverse order.
 */
export function decisionRows(records: readonly DecisionRecord[]): DecisionRow[] {
  return [...records]
    .map((rec, i) => ({ rec, i }))
    .sort((a, b) => Date.parse(b.rec.decided_at) - Date.parse(a.rec.decided_at) || b.i - a.i)
    .map(({ rec }, i) => rowOf(rec, i));
}

/** The single neutral row shown when the folder has no journal yet. ASCII, never a warning. */
export const NOT_SET_UP_LABEL = "AXIOM is not set up in this folder";
export const NOT_SET_UP_TOOLTIP =
  "No .axiom directory here. Run AXIOM: Init, or open a folder where axiom init has been run.";
