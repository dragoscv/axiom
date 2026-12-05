/**
 * ACP (Agent Client Protocol, agentclientprotocol.com — Zed, JetBrains, OpenCode, Gemini CLI …)
 * adapter for the AXIOM gate. ACP has no hook API: an agent asks the CLIENT for permission with
 * `session/request_permission` `{sessionId, toolCall:{toolCallId, name?, title, kind, locations?,
 * rawInput?, content?}, options:[{optionId, name, kind: allow_once|allow_always|reject_once|
 * reject_always}]}` and the client answers `{outcome:{outcome:"selected", optionId}}` or
 * `{outcome:{outcome:"cancelled"}}` (spec re-read 2026-10-19).
 *
 * - {@link acpPermissionDecision} maps one request to gate payloads (one per target), runs the
 *   in-process gate and picks the matching option.
 * - {@link runAcpProxy} sits between client and agent on line-delimited JSON-RPC stdio, forwards
 *   every message unchanged, and answers `session/request_permission` ITSELF only when the gate
 *   denies — an allow is forwarded so the human keeps the final say.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { type GateOptions, type GateResult, runGate } from "./gate.js";

export type AcpPermissionOptionKind =
  | "allow_once"
  | "allow_always"
  | "reject_once"
  | "reject_always";

export interface AcpPermissionOption {
  optionId: string;
  name?: string;
  kind: AcpPermissionOptionKind | string;
}

export interface AcpToolCall {
  toolCallId?: string;
  name?: string | null;
  title?: string;
  kind?: string;
  locations?: { path: string; line?: number | null }[] | null;
  rawInput?: unknown;
  content?: unknown[] | null;
}

export interface AcpPermissionRequest {
  sessionId?: string;
  toolCall: AcpToolCall;
  options: AcpPermissionOption[];
}

export type AcpOutcome = { outcome: "selected"; optionId: string } | { outcome: "cancelled" };

export interface AcpDecision {
  outcome: AcpOutcome;
  decision: "allow" | "deny";
  /** First deny reason (`AXIOM GATE DENY <code>: …`). */
  reason?: string;
  code?: string;
}

export type GateRunner = (payloadText: string, opts: GateOptions) => Promise<GateResult>;

export interface AcpGateOptions {
  /** Session working directory (ACP `session/new` `cwd`); absolute. */
  cwd: string;
  /** Extra gate options (`profilePath`, `home`, …). `format` is always `claude`. */
  gate?: GateOptions;
  /** Test seam; default the in-process {@link runGate}. */
  runGate?: GateRunner;
}

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
}

const WRITE_KINDS = new Set(["edit", "delete", "move"]);

/** `{path, newText}` of every ACP `diff` content item. */
function diffs(call: AcpToolCall): { path: string; newText: string | undefined }[] {
  const out: { path: string; newText: string | undefined }[] = [];
  for (const c of call.content ?? []) {
    const r = asRecord(c);
    if (r?.type === "diff" && typeof r.path === "string" && r.path !== "") {
      out.push({ path: r.path, newText: typeof r.newText === "string" ? r.newText : undefined });
    }
  }
  return out;
}

function commandOf(raw: unknown): string | undefined {
  if (typeof raw === "string") return raw;
  const r = asRecord(raw);
  if (r === undefined) return undefined;
  for (const k of ["command", "cmd", "commandLine", "script"]) {
    const v = r[k];
    if (typeof v === "string" && v !== "") {
      const args = Array.isArray(r.args) ? r.args.filter((a) => typeof a === "string") : [];
      return [v, ...args].join(" ");
    }
    if (Array.isArray(v) && v.every((a) => typeof a === "string")) return v.join(" ");
  }
  return undefined;
}

/**
 * Gate payloads (Claude shape) for one ACP tool call: `edit`/`move` → one `Write` per target
 * (diff content first, then `locations`, then a path in `rawInput`), `delete` → `delete_file`,
 * `execute` → `Bash`, anything else → the tool's own `name` + `rawInput` (the gate classifies by
 * name; a nameless read/search/think call is allowed). A write kind with no target yields one
 * pathless `Write` so the gate denies it (`ERR_UNSUPPORTED_OP`) — never a silent allow.
 */
export function acpToGatePayloads(
  call: AcpToolCall,
  cwd: string,
  sessionId?: string,
): Record<string, unknown>[] {
  const base = {
    hook_event_name: "PreToolUse",
    cwd,
    ...(sessionId ? { session_id: sessionId } : {}),
  };
  const raw = asRecord(call.rawInput) ?? {};
  const kind = call.kind ?? "other";
  if (WRITE_KINDS.has(kind)) {
    const tool = kind === "delete" ? "delete_file" : "Write";
    const seen = new Set<string>();
    const out: Record<string, unknown>[] = [];
    const add = (p: string, content?: string) => {
      if (seen.has(p)) return;
      seen.add(p);
      out.push({
        ...base,
        tool_name: tool,
        tool_input: content === undefined ? { file_path: p } : { file_path: p, content },
      });
    };
    for (const d of diffs(call)) add(d.path, d.newText);
    for (const l of call.locations ?? []) if (typeof l?.path === "string" && l.path) add(l.path);
    for (const k of ["file_path", "filePath", "path", "destination", "target"]) {
      const v = raw[k];
      if (typeof v === "string" && v !== "")
        add(v, typeof raw.content === "string" ? raw.content : undefined);
    }
    return out.length > 0 ? out : [{ ...base, tool_name: tool, tool_input: {} }];
  }
  if (kind === "execute") {
    const command = commandOf(call.rawInput);
    return [{ ...base, tool_name: "Bash", tool_input: command === undefined ? {} : { command } }];
  }
  const name = typeof call.name === "string" && call.name !== "" ? call.name : undefined;
  return name === undefined ? [] : [{ ...base, tool_name: name, tool_input: raw }];
}

/** A deny reason and code, or `undefined` when every payload was allowed. */
export interface GateDenial {
  reason?: string;
  code?: string;
}

/**
 * Run the gate over one call's payloads: the first deny wins and a gate that THROWS is a deny
 * (fail closed), reported as `ERR_INTERNAL` with the thrown message — never a silent allow.
 */
export async function judgeGatePayloads(
  payloads: readonly Record<string, unknown>[],
  cwd: string,
  opts: AcpGateOptions,
): Promise<GateDenial | undefined> {
  const gate = opts.runGate ?? runGate;
  for (const p of payloads) {
    let r: GateResult;
    try {
      r = await gate(JSON.stringify(p), { ...opts.gate, root: cwd, format: "claude" });
    } catch (err) {
      return {
        reason: `AXIOM GATE DENY ERR_INTERNAL: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    if (r.decision === "deny") {
      const reason = r.stderr.find((l) => l.startsWith("AXIOM GATE"));
      return {
        ...(reason === undefined ? {} : { reason }),
        ...(r.code === undefined ? {} : { code: r.code }),
      };
    }
  }
  return undefined;
}

/** ACP agent → client requests that WRITE or EXECUTE; each is judged before it is forwarded. */
export const ACP_GATED_CLIENT_METHODS = ["fs/write_text_file", "terminal/create"] as const;

/** JSON-RPC error code the proxy answers an agent with when the gate denies a client request. */
export const ACP_GATE_DENIED_CODE = -32000;

/**
 * Gate payloads (Claude shape) for one agent → client REQUEST. ACP has no hook for its own `fs/*`
 * and `terminal/*` methods — the agent asks the CLIENT directly — so without this the proxy
 * forwarded `fs/write_text_file` and `terminal/create` ungated and an agent could write or
 * execute wherever the client enforced nothing (MC-11/12). A GATED method whose target is
 * missing yields one PATHLESS payload, so the gate denies it instead of the proxy allowing a
 * nameless write. Returns `[]` for a method that is not gated (forward untouched).
 */
export function acpClientGatePayloads(
  method: string,
  params: Json,
  cwd: string,
): Record<string, unknown>[] {
  if (!(ACP_GATED_CLIENT_METHODS as readonly string[]).includes(method)) return [];
  const base = {
    hook_event_name: "PreToolUse",
    cwd: typeof params.cwd === "string" && params.cwd !== "" ? params.cwd : cwd,
    ...(typeof params.sessionId === "string" ? { session_id: params.sessionId } : {}),
  };
  if (method === "fs/write_text_file") {
    const path = typeof params.path === "string" ? params.path : "";
    const content = typeof params.content === "string" ? params.content : undefined;
    return [
      {
        ...base,
        tool_name: "Write",
        tool_input:
          path === "" ? {} : { file_path: path, ...(content === undefined ? {} : { content }) },
      },
    ];
  }
  const command = commandOf(params);
  return [{ ...base, tool_name: "Bash", tool_input: command === undefined ? {} : { command } }];
}

function pick(
  options: readonly AcpPermissionOption[],
  kinds: readonly string[],
): string | undefined {
  for (const k of kinds) {
    const o = options.find((x) => x.kind === k);
    if (o !== undefined) return o.optionId;
  }
  return undefined;
}

/**
 * MC-11: ACP's own example sends a permission request whose `toolCall` carries only
 * `toolCallId` — the kind, locations, content and rawInput arrive earlier in `session/update`
 * notifications. Judging the request alone therefore saw NO target and allowed everything. Merge
 * what the session announced, letting the request override it where it does say something.
 */
export function mergeTrackedToolCall(
  known: AcpToolCall | undefined,
  req: AcpToolCall,
): AcpToolCall {
  if (known === undefined) return req;
  const merged: AcpToolCall = { ...known, ...req };
  if (merged.toolCallId === undefined && known.toolCallId !== undefined) {
    merged.toolCallId = known.toolCallId;
  }
  if (merged.name == null && known.name != null) merged.name = known.name;
  if (merged.title === undefined && known.title !== undefined) merged.title = known.title;
  if (merged.kind === undefined && known.kind !== undefined) merged.kind = known.kind;
  if (merged.locations == null && known.locations != null) merged.locations = known.locations;
  if (merged.rawInput === undefined && known.rawInput !== undefined) {
    merged.rawInput = known.rawInput;
  }
  if (merged.content == null && known.content != null) merged.content = known.content;
  return merged;
}

/**
 * Judge one `session/request_permission`. Allow → the `allow_once` option (never `allow_always`
 * on the user's behalf); deny (or ask) → `reject_once`, else `reject_always`, else `cancelled`.
 * A gate that throws is a deny (fail closed).
 */
export async function acpPermissionDecision(
  request: AcpPermissionRequest,
  opts: AcpGateOptions,
): Promise<AcpDecision> {
  const denied = await judgeGatePayloads(
    acpToGatePayloads(request.toolCall, opts.cwd, request.sessionId),
    opts.cwd,
    opts,
  );
  if (denied === undefined) {
    const id = pick(request.options, ["allow_once", "allow_always"]);
    // No allow option at all: nothing to select; the proxy forwards to the human.
    return {
      outcome: id === undefined ? { outcome: "cancelled" } : { outcome: "selected", optionId: id },
      decision: "allow",
    };
  }
  const id = pick(request.options, ["reject_once", "reject_always"]);
  return {
    outcome: id === undefined ? { outcome: "cancelled" } : { outcome: "selected", optionId: id },
    decision: "deny",
    ...denied,
  };
}

// ----------------------------------------------------------------- proxy --

export interface AcpProxyOptions {
  /** Lines from the ACP client (the proxy's stdin). */
  clientIn: Readable;
  /** Lines to the ACP client (the proxy's stdout). */
  clientOut: Writable;
  /** Lines from the agent (its stdout). */
  agentIn: Readable;
  /** Lines to the agent (its stdin). */
  agentOut: Writable;
  /** Fallback cwd when a session's `cwd` was not seen (`--root`). */
  root: string;
  gate?: GateOptions;
  /** Test seam. */
  decide?: (req: AcpPermissionRequest, cwd: string) => Promise<AcpDecision>;
  /** Test seam: judge the payloads of an agent → client write/execute request (MC-11/12). */
  judgePayloads?: (
    payloads: readonly Record<string, unknown>[],
    cwd: string,
  ) => Promise<GateDenial | undefined>;
  /** Called with every gate deny the proxy answered (stderr logging). */
  onDeny?: (d: AcpDecision, req: AcpPermissionRequest) => void;
}

type Json = Record<string, unknown>;

function parseLine(line: string): Json | undefined {
  try {
    return asRecord(JSON.parse(line));
  } catch {
    return undefined;
  }
}

const idKey = (id: unknown): string => JSON.stringify(id);

/**
 * Forward line-delimited JSON-RPC both ways. Session cwds are learned from `session/new` (request
 * `cwd` + response `sessionId`) and `session/load` (`sessionId` + `cwd`). Agent → client lines are
 * handled in order, so a permission answer can never be overtaken by a later message. Resolves
 * when both inbound streams have ended.
 */
export async function runAcpProxy(opts: AcpProxyOptions): Promise<void> {
  const sessionCwd = new Map<string, string>();
  const pendingNew = new Map<string, string>();
  /** MC-11: what `session/update` announced per `toolCallId`, so a thin permission request is judged. */
  const toolCalls = new Map<string, AcpToolCall>();
  const decide =
    opts.decide ??
    ((req: AcpPermissionRequest, cwd: string) =>
      acpPermissionDecision(req, { cwd, ...(opts.gate === undefined ? {} : { gate: opts.gate }) }));
  const gateOpts: AcpGateOptions = {
    cwd: opts.root,
    ...(opts.gate === undefined ? {} : { gate: opts.gate }),
  };
  const judge =
    opts.judgePayloads ??
    ((payloads: readonly Record<string, unknown>[], cwd: string) =>
      judgeGatePayloads(payloads, cwd, gateOpts));
  /** The cwd of a session seen via `session/new` / `session/load`, else `--root`. */
  const cwdFor = (params: Json): string =>
    (typeof params.sessionId === "string" ? sessionCwd.get(params.sessionId) : undefined) ??
    opts.root;
  const send = (w: Writable, msg: string) => {
    w.write(`${msg}\n`);
  };

  const fromClient = (async () => {
    for await (const line of createInterface({ input: opts.clientIn, crlfDelay: Infinity })) {
      const msg = parseLine(line);
      const params = asRecord(msg?.params);
      if (
        msg?.method === "session/new" &&
        msg.id !== undefined &&
        typeof params?.cwd === "string"
      ) {
        pendingNew.set(idKey(msg.id), params.cwd);
      } else if (
        (msg?.method === "session/load" || msg?.method === "session/resume") &&
        typeof params?.sessionId === "string" &&
        typeof params.cwd === "string"
      ) {
        sessionCwd.set(params.sessionId, params.cwd);
      }
      send(opts.agentOut, line);
    }
    opts.agentOut.end();
  })();

  const fromAgent = (async () => {
    for await (const line of createInterface({ input: opts.agentIn, crlfDelay: Infinity })) {
      const msg = parseLine(line);
      if (msg !== undefined && msg.method === undefined && msg.id !== undefined) {
        const cwd = pendingNew.get(idKey(msg.id));
        const sid = asRecord(msg.result)?.sessionId;
        if (cwd !== undefined) {
          pendingNew.delete(idKey(msg.id));
          if (typeof sid === "string") sessionCwd.set(sid, cwd);
        }
      }
      const params = asRecord(msg?.params);
      // MC-11: ACP announces tool calls with `session/update` notifications, and its permission
      // request may then carry nothing but the `toolCallId`. Keep the announced facts.
      if (msg?.method === "session/update" && params !== undefined) {
        const u = asRecord(params.update);
        if (u !== undefined && typeof u.toolCallId === "string") {
          const prev = toolCalls.get(u.toolCallId) ?? { toolCallId: u.toolCallId };
          const next: AcpToolCall = { ...prev };
          if (typeof u.title === "string") next.title = u.title;
          if (typeof u.name === "string") next.name = u.name;
          if (typeof u.kind === "string") next.kind = u.kind;
          if (Array.isArray(u.locations)) {
            next.locations = u.locations as NonNullable<AcpToolCall["locations"]>;
          }
          if (u.rawInput !== undefined) next.rawInput = u.rawInput;
          if (Array.isArray(u.content)) next.content = u.content;
          toolCalls.set(u.toolCallId, next);
        }
      }
      if (msg?.method === "session/request_permission" && msg.id !== undefined && params) {
        // MC-11: remember what the session announced about each tool call before judging one.
        const raw = params as unknown as AcpPermissionRequest;
        const known =
          typeof raw.toolCall?.toolCallId === "string"
            ? toolCalls.get(raw.toolCall.toolCallId)
            : undefined;
        const req: AcpPermissionRequest = {
          ...raw,
          toolCall: mergeTrackedToolCall(known, raw.toolCall),
        };
        const cwd =
          (typeof req.sessionId === "string" ? sessionCwd.get(req.sessionId) : undefined) ??
          opts.root;
        let d: AcpDecision;
        try {
          d = await decide(req, cwd);
        } catch (err) {
          d = {
            outcome: { outcome: "cancelled" },
            decision: "deny",
            reason: `AXIOM GATE DENY ERR_INTERNAL: ${err instanceof Error ? err.message : String(err)}`,
          };
        }
        if (d.decision === "deny") {
          opts.onDeny?.(d, req);
          send(
            opts.agentOut,
            JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { outcome: d.outcome } }),
          );
          continue;
        }
      }
      // MC-11/12: an agent → client WRITE or EXECUTE request is judged here too. ACP defines no
      // hook for its `fs/*` / `terminal/*` methods, so before this the gate never saw them and an
      // agent could write or execute wherever the client enforced nothing. A deny answers the
      // AGENT with a JSON-RPC error and the request is never forwarded.
      if (
        msg !== undefined &&
        typeof msg.method === "string" &&
        msg.id !== undefined &&
        params !== undefined
      ) {
        const payloads = acpClientGatePayloads(msg.method, params, cwdFor(params));
        if (payloads.length > 0) {
          let denial: GateDenial | undefined;
          try {
            denial = await judge(payloads, cwdFor(params));
          } catch (err) {
            denial = {
              reason: `AXIOM GATE DENY ERR_INTERNAL: ${err instanceof Error ? err.message : String(err)}`,
            };
          }
          if (denial !== undefined) {
            opts.onDeny?.(
              { outcome: { outcome: "cancelled" }, decision: "deny", ...denial },
              {
                ...(typeof params.sessionId === "string" ? { sessionId: params.sessionId } : {}),
                toolCall: {
                  name: msg.method,
                  kind: msg.method === "terminal/create" ? "execute" : "edit",
                  rawInput: params,
                },
                options: [],
              },
            );
            send(
              opts.agentOut,
              JSON.stringify({
                jsonrpc: "2.0",
                id: msg.id,
                error: {
                  code: ACP_GATE_DENIED_CODE,
                  message: denial.reason ?? `AXIOM GATE DENY ${msg.method}`,
                  ...(denial.code === undefined ? {} : { data: { code: denial.code } }),
                },
              }),
            );
            continue;
          }
        }
      }
      send(opts.clientOut, line);
    }
    opts.clientOut.end();
  })();

  await Promise.all([fromClient, fromAgent]);
}

/**
 * `axiom acp-proxy --root <dir> -- <agent> [args…]`: spawn the agent (args array, no shell) and
 * proxy the given client streams to it. Resolves with the agent's exit code.
 */
export async function runAcpProxyWithAgent(
  argv: readonly string[],
  io: {
    clientIn: Readable;
    clientOut: Writable;
    root: string;
    gate?: GateOptions;
    onDeny?: AcpProxyOptions["onDeny"];
  },
  spawnAgent: (argv: readonly string[]) => ChildProcess = (a) =>
    spawn(a[0] ?? "", a.slice(1), { stdio: ["pipe", "pipe", "inherit"], windowsHide: true }),
): Promise<number> {
  if (argv.length === 0) throw new Error("acp-proxy needs the agent command after --");
  const child = spawnAgent(argv);
  if (child.stdin === null || child.stdout === null) throw new Error("agent stdio is not piped");
  const exited = new Promise<number>((resolve) => {
    child.on("error", () => resolve(1));
    child.on("close", (code) => resolve(code ?? 1));
  });
  await runAcpProxy({
    clientIn: io.clientIn,
    clientOut: io.clientOut,
    agentIn: child.stdout,
    agentOut: child.stdin,
    root: io.root,
    ...(io.gate === undefined ? {} : { gate: io.gate }),
    ...(io.onDeny === undefined ? {} : { onDeny: io.onDeny }),
  });
  return exited;
}
