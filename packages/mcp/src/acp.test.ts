import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ACP_GATE_DENIED_CODE,
  type AcpDecision,
  type AcpPermissionRequest,
  acpClientGatePayloads,
  acpPermissionDecision,
  acpToGatePayloads,
  mergeTrackedToolCall,
  runAcpProxy,
} from "./acp.js";
import type { GateOptions, GateResult } from "./gate.js";
import { tmpRepo } from "./test-helpers.js";

let repo: Awaited<ReturnType<typeof tmpRepo>>;
let home: Awaited<ReturnType<typeof tmpRepo>>;
const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };

beforeEach(async () => {
  repo = await tmpRepo("axiom-acp-");
  home = await tmpRepo("axiom-acp-home-");
  process.env.HOME = home.root;
  process.env.USERPROFILE = home.root;
  await mkdir(join(repo.root, ".git")); // root discovery stops here
});
afterEach(async () => {
  for (const k of ["HOME", "USERPROFILE"] as const) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  await Promise.all([repo.cleanup(), home.cleanup()]);
});

const OPTIONS = [
  { optionId: "yes", name: "Allow once", kind: "allow_once" },
  { optionId: "always", name: "Always", kind: "allow_always" },
  { optionId: "no", name: "Reject", kind: "reject_once" },
];

const req = (toolCall: AcpPermissionRequest["toolCall"], options = OPTIONS) => ({
  sessionId: "sess_1",
  toolCall,
  options,
});

describe("acpToGatePayloads", () => {
  it("edit → one Write per diff/location/rawInput path (deduplicated), with diff newText as content", () => {
    const p = acpToGatePayloads(
      {
        toolCallId: "c1",
        kind: "edit",
        content: [{ type: "diff", path: "/r/a.ts", oldText: "x", newText: "y" }],
        locations: [{ path: "/r/a.ts" }, { path: "/r/b.ts", line: 3 }],
      },
      "/r",
      "s",
    );
    expect(p).toEqual([
      {
        hook_event_name: "PreToolUse",
        cwd: "/r",
        session_id: "s",
        tool_name: "Write",
        tool_input: { file_path: "/r/a.ts", content: "y" },
      },
      {
        hook_event_name: "PreToolUse",
        cwd: "/r",
        session_id: "s",
        tool_name: "Write",
        tool_input: { file_path: "/r/b.ts" },
      },
    ]);
  });

  it("delete → delete_file; execute → Bash with the command (argv joined); write kind without target → pathless Write", () => {
    expect(
      acpToGatePayloads({ kind: "delete", locations: [{ path: "/r/x" }] }, "/r")[0],
    ).toMatchObject({
      tool_name: "delete_file",
      tool_input: { file_path: "/r/x" },
    });
    expect(
      acpToGatePayloads(
        { kind: "execute", rawInput: { command: "rm", args: ["-rf", ".git"] } },
        "/r",
      )[0],
    ).toMatchObject({ tool_name: "Bash", tool_input: { command: "rm -rf .git" } });
    expect(acpToGatePayloads({ kind: "edit" }, "/r")).toEqual([
      { hook_event_name: "PreToolUse", cwd: "/r", tool_name: "Write", tool_input: {} },
    ]);
    expect(acpToGatePayloads({ kind: "read", locations: [{ path: "/r/x" }] }, "/r")).toEqual([]);
  });
});

describe("acpPermissionDecision (real in-process gate)", () => {
  it("allowed edit → allow_once (never allow_always)", async () => {
    const d = await acpPermissionDecision(
      req({
        toolCallId: "c1",
        kind: "edit",
        locations: [{ path: join(repo.root, "src", "a.ts") }],
      }),
      { cwd: repo.root, gate: { home: home.root } },
    );
    expect(d).toEqual({ outcome: { outcome: "selected", optionId: "yes" }, decision: "allow" });
  });

  it("edit of .env → reject_once with the gate code and reason", async () => {
    const d = await acpPermissionDecision(
      req({
        kind: "edit",
        content: [{ type: "diff", path: join(repo.root, ".env"), newText: "X=1" }],
      }),
      { cwd: repo.root, gate: { home: home.root } },
    );
    expect(d.decision).toBe("deny");
    expect(d.outcome).toEqual({ outcome: "selected", optionId: "no" });
    expect(d.code).toBe("path.deny");
    expect(d.reason).toMatch(/^AXIOM GATE DENY path\.deny: .*\.env/);
  });

  it("an edit with no target is denied (ERR_UNSUPPORTED_OP); execute rm .git is denied", async () => {
    const none = await acpPermissionDecision(req({ kind: "edit" }), {
      cwd: repo.root,
      gate: { home: home.root },
    });
    expect(none.decision).toBe("deny");
    expect(none.code).toBe("ERR_UNSUPPORTED_OP");
    const rm = await acpPermissionDecision(
      req({ kind: "execute", rawInput: { command: "rm -rf .git/hooks" } }),
      { cwd: repo.root, gate: { home: home.root } },
    );
    expect(rm.decision).toBe("deny");
  });

  it("only reject_always offered → it; no reject option → cancelled; a throwing gate → deny", async () => {
    const deny = async (_t: string, _o: GateOptions): Promise<GateResult> => ({
      decision: "deny",
      verdict: "deny",
      exitCode: 0,
      code: "path.deny",
      stderr: ["AXIOM GATE DENY path.deny: x"],
      durationMs: 0,
    });
    const call = { kind: "edit", locations: [{ path: "/r/a" }] };
    const always = [
      { optionId: "never", kind: "reject_always" },
      { optionId: "ok", kind: "allow_once" },
    ];
    expect(
      (await acpPermissionDecision(req(call, always), { cwd: "/r", runGate: deny })).outcome,
    ).toEqual({ outcome: "selected", optionId: "never" });
    expect(
      (
        await acpPermissionDecision(req(call, [{ optionId: "ok", kind: "allow_once" }]), {
          cwd: "/r",
          runGate: deny,
        })
      ).outcome,
    ).toEqual({ outcome: "cancelled" });
    const boom = await acpPermissionDecision(req(call), {
      cwd: "/r",
      runGate: async () => {
        throw new Error("boom");
      },
    });
    expect(boom.decision).toBe("deny");
    expect(boom.reason).toContain("ERR_INTERNAL: boom");
  });
});

/** Line collector for a PassThrough. */
function lines(s: PassThrough): string[] {
  const out: string[] = [];
  let buf = "";
  s.on("data", (c: Buffer) => {
    buf += c.toString("utf8");
    let i = buf.indexOf("\n");
    while (i >= 0) {
      out.push(buf.slice(0, i));
      buf = buf.slice(i + 1);
      i = buf.indexOf("\n");
    }
  });
  return out;
}

describe("runAcpProxy", () => {
  it("forwards everything, answers a denied request_permission itself, forwards an allowed one", async () => {
    const clientIn = new PassThrough();
    const clientOut = new PassThrough();
    const agentIn = new PassThrough();
    const agentOut = new PassThrough();
    const toClient = lines(clientOut);
    const toAgent = lines(agentOut);
    const asked: [AcpPermissionRequest, string][] = [];
    const denied: AcpDecision[] = [];
    const proxy = runAcpProxy({
      clientIn,
      clientOut,
      agentIn,
      agentOut,
      root: "/fallback",
      decide: async (r, cwd) => {
        asked.push([r, cwd]);
        return r.toolCall.toolCallId === "bad"
          ? {
              outcome: { outcome: "selected", optionId: "no" },
              decision: "deny",
              reason: "AXIOM GATE DENY x",
            }
          : { outcome: { outcome: "selected", optionId: "yes" }, decision: "allow" };
      },
      onDeny: (d) => denied.push(d),
    });
    const newReq = {
      jsonrpc: "2.0",
      id: 1,
      method: "session/new",
      params: { cwd: "/work", mcpServers: [] },
    };
    clientIn.write(`${JSON.stringify(newReq)}\n`);
    agentIn.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, result: { sessionId: "S" } })}\n`);
    const upd = {
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: "S", update: { sessionUpdate: "tool_call" } },
    };
    agentIn.write(`${JSON.stringify(upd)}\n`);
    const bad = {
      jsonrpc: "2.0",
      id: 7,
      method: "session/request_permission",
      params: { sessionId: "S", toolCall: { toolCallId: "bad", kind: "edit" }, options: OPTIONS },
    };
    const good = {
      ...bad,
      id: 8,
      params: { ...bad.params, toolCall: { toolCallId: "good", kind: "edit" } },
    };
    agentIn.write(`${JSON.stringify(bad)}\n`);
    agentIn.write(`${JSON.stringify(good)}\n`);
    agentIn.write("not json\n");
    const answer = {
      jsonrpc: "2.0",
      id: 8,
      result: { outcome: { outcome: "selected", optionId: "yes" } },
    };
    clientIn.write(`${JSON.stringify(answer)}\n`);
    clientIn.end();
    agentIn.end();
    await proxy;

    // Client → agent and the proxy's own answers are independent streams: order only within each.
    const agentGot = toAgent.map((l) => JSON.parse(l) as { id: number });
    expect(agentGot[0]).toEqual(newReq);
    expect(agentGot.slice(1).sort((a, b) => a.id - b.id)).toEqual([
      { jsonrpc: "2.0", id: 7, result: { outcome: { outcome: "selected", optionId: "no" } } },
      answer,
    ]);
    expect(toClient).toEqual([
      JSON.stringify({ jsonrpc: "2.0", id: 1, result: { sessionId: "S" } }),
      JSON.stringify(upd),
      JSON.stringify(good),
      "not json",
    ]);
    // The session cwd learned from session/new is what the gate judged against.
    expect(asked.map(([r, cwd]) => [r.toolCall.toolCallId, cwd])).toEqual([
      ["bad", "/work"],
      ["good", "/work"],
    ]);
    expect(denied).toHaveLength(1);
  });

  it("unknown session → --root fallback; a decide() that throws answers cancelled (fail closed)", async () => {
    const clientIn = new PassThrough();
    const clientOut = new PassThrough();
    const agentIn = new PassThrough();
    const agentOut = new PassThrough();
    const toAgent = lines(agentOut);
    const toClient = lines(clientOut);
    const cwds: string[] = [];
    const proxy = runAcpProxy({
      clientIn,
      clientOut,
      agentIn,
      agentOut,
      root: "/fallback",
      decide: async (_r, cwd) => {
        cwds.push(cwd);
        throw new Error("boom");
      },
    });
    agentIn.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: "p", method: "session/request_permission", params: { sessionId: "?", toolCall: { kind: "edit" }, options: OPTIONS } })}\n`,
    );
    agentIn.end();
    clientIn.end();
    await proxy;
    expect(cwds).toEqual(["/fallback"]);
    expect(toClient).toEqual([]);
    expect(toAgent.map((l) => JSON.parse(l))).toEqual([
      { jsonrpc: "2.0", id: "p", result: { outcome: { outcome: "cancelled" } } },
    ]);
  });
});

describe("MC-11/12: the proxy gates the agent's own fs/terminal requests", () => {
  it("MC-11: merges the request over what the session announced, request fields winning", () => {
    const merged = mergeTrackedToolCall(
      {
        toolCallId: "c1",
        kind: "edit",
        locations: [{ path: "/r/.env" }],
        rawInput: { path: "/r/.env" },
      },
      { toolCallId: "c1", title: "Edit file" },
    );
    expect(merged.kind).toBe("edit");
    expect(merged.locations).toEqual([{ path: "/r/.env" }]);
    expect(merged.title).toBe("Edit file");
    // A request that says nothing of its own still gets the announced facts.
    const thin = mergeTrackedToolCall({ toolCallId: "c1", kind: "edit" }, { toolCallId: "c1" });
    expect(thin.kind).toBe("edit");
    // No announcement at all -> the request is used unchanged.
    expect(mergeTrackedToolCall(undefined, { toolCallId: "c9" })).toEqual({ toolCallId: "c9" });
  });

  it("MC-11: the merged request is denied by the REAL gate, not only by the seam", async () => {
    const d = await acpPermissionDecision(
      {
        sessionId: "S",
        toolCall: mergeTrackedToolCall(
          {
            toolCallId: "c1",
            kind: "edit",
            content: [{ type: "diff", path: join(repo.root, ".env"), newText: "X=1" }],
          },
          { toolCallId: "c1" },
        ),
        options: OPTIONS,
      },
      { cwd: repo.root, gate: { home: home.root } },
    );
    expect(d.decision).toBe("deny");
    expect(d.outcome).toEqual({ outcome: "selected", optionId: "no" });
  });

  it("MC-11: a permission request carrying only toolCallId is still judged and denied", async () => {
    const clientIn = new PassThrough();
    const clientOut = new PassThrough();
    const agentIn = new PassThrough();
    const agentOut = new PassThrough();
    const toClient = lines(clientOut);
    const toAgent = lines(agentOut);
    const judged: AcpPermissionRequest[] = [];
    const proxy = runAcpProxy({
      clientIn,
      clientOut,
      agentIn,
      agentOut,
      root: repo.root,
      decide: async (r) => {
        judged.push(r);
        return r.toolCall.kind === "edit"
          ? {
              outcome: { outcome: "selected", optionId: "no" },
              decision: "deny",
              reason: "AXIOM GATE DENY path.deny: .env",
            }
          : { outcome: { outcome: "selected", optionId: "yes" }, decision: "allow" };
      },
    });
    clientIn.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session/new", params: { cwd: repo.root } })}\n`,
    );
    agentIn.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, result: { sessionId: "S" } })}\n`);
    await new Promise((r) => setTimeout(r, 10));
    // The session announces the call first; the permission request then names only its id — which
    // is exactly what ACP's own example does, and used to mean "no target, allow".
    agentIn.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: "S",
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "c1",
            kind: "edit",
            content: [{ type: "diff", path: join(repo.root, ".env"), newText: "X=1" }],
          },
        },
      })}\n`,
    );
    agentIn.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 7,
        method: "session/request_permission",
        params: { sessionId: "S", toolCall: { toolCallId: "c1" }, options: OPTIONS },
      })}\n`,
    );
    agentIn.end();
    clientIn.end();
    await proxy;

    const answered = toAgent.map(
      (l) => JSON.parse(l) as { id?: number; result?: { outcome?: { optionId?: string } } },
    );
    // The proxy judged the ANNOUNCED call, not the thin request (that is the whole fix).
    expect(judged).toHaveLength(1);
    expect(judged[0]?.toolCall.kind).toBe("edit");
    expect(judged[0]?.toolCall.content).toEqual([
      { type: "diff", path: join(repo.root, ".env"), newText: "X=1" },
    ]);
    // Denied in-process, with the reject option: the client never sees the request.
    expect(answered.find((m) => m.id === 7)?.result?.outcome?.optionId).toBe("no");
    expect(toClient.some((l) => l.includes('"id":7'))).toBe(false);
  });

  it("maps fs/write_text_file → Write and terminal/create → Bash, and leaves other methods alone", () => {
    expect(
      acpClientGatePayloads(
        "fs/write_text_file",
        { sessionId: "s", path: "/r/a.ts", content: "x" },
        "/r",
      ),
    ).toEqual([
      {
        hook_event_name: "PreToolUse",
        cwd: "/r",
        session_id: "s",
        tool_name: "Write",
        tool_input: { file_path: "/r/a.ts", content: "x" },
      },
    ]);
    expect(
      acpClientGatePayloads("terminal/create", { command: "rm", args: ["-rf", ".git"] }, "/r")[0],
    ).toMatchObject({ tool_name: "Bash", tool_input: { command: "rm -rf .git" } });
    // `params.cwd` (the session's own directory) wins over the proxy's fallback.
    expect(
      acpClientGatePayloads("fs/write_text_file", { path: "/r/a", cwd: "/other" }, "/r")[0],
    ).toMatchObject({ cwd: "/other" });
    // Not a gated method → forwarded untouched.
    expect(acpClientGatePayloads("fs/read_text_file", { path: "/r/a" }, "/r")).toEqual([]);
    // A GATED method with no target is a PATHLESS payload, so the gate denies it rather than the
    // proxy waving through a nameless write.
    expect(acpClientGatePayloads("fs/write_text_file", {}, "/r")).toEqual([
      { hook_event_name: "PreToolUse", cwd: "/r", tool_name: "Write", tool_input: {} },
    ]);
  });

  it("answers a denied write/execute to the AGENT and never forwards it to the client", async () => {
    const clientIn = new PassThrough();
    const clientOut = new PassThrough();
    const agentIn = new PassThrough();
    const agentOut = new PassThrough();
    const toClient = lines(clientOut);
    const toAgent = lines(agentOut);
    const judged: [readonly Record<string, unknown>[], string][] = [];
    const proxy = runAcpProxy({
      clientIn,
      clientOut,
      agentIn,
      agentOut,
      root: "/fallback",
      judgePayloads: async (payloads, cwd) => {
        judged.push([payloads, cwd]);
        const text = JSON.stringify(payloads);
        if (text.includes(".env")) {
          return { reason: "AXIOM GATE DENY path.deny: .env", code: "path.deny" };
        }
        if (text.includes("rm -rf")) return { reason: "AXIOM GATE DENY cmd.deny: rm" };
        return undefined;
      },
    });
    clientIn.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session/new", params: { cwd: "/work" } })}\n`,
    );
    agentIn.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, result: { sessionId: "S" } })}\n`);
    // Let the session cwd land before the calls it decides are judged.
    await new Promise((r) => setTimeout(r, 10));
    const write = (id: number, path: string) => ({
      jsonrpc: "2.0",
      id,
      method: "fs/write_text_file",
      params: { sessionId: "S", path, content: "X=1" },
    });
    agentIn.write(`${JSON.stringify(write(9, "/work/.env"))}\n`);
    agentIn.write(`${JSON.stringify(write(10, "/work/ok.ts"))}\n`);
    agentIn.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 11, method: "terminal/create", params: { sessionId: "S", command: "rm", args: ["-rf", "."] } })}\n`,
    );
    agentIn.end();
    clientIn.end();
    await proxy;

    type Answer = {
      id: number;
      error?: { code: number; message: string; data?: { code?: string } };
    };
    const answered = toAgent.map((l) => JSON.parse(l) as Answer);
    const deniedEnv = answered.find((m) => m.id === 9);
    expect(deniedEnv?.error?.code).toBe(ACP_GATE_DENIED_CODE);
    expect(deniedEnv?.error?.data?.code).toBe("path.deny");
    expect(answered.find((m) => m.id === 11)?.error?.code).toBe(ACP_GATE_DENIED_CODE);
    // The allowed write is forwarded; neither denied request is.
    expect(toClient.some((l) => l.includes('"id":9'))).toBe(false);
    expect(toClient.some((l) => l.includes('"id":11'))).toBe(false);
    expect(toClient.some((l) => l.includes('"id":10'))).toBe(true);
    // Every call was judged against the cwd learned from `session/new`.
    expect(judged).toHaveLength(3);
    expect(judged.map(([, cwd]) => cwd)).toEqual(["/work", "/work", "/work"]);
  });
});
