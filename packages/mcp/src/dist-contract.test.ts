import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * DIST-LEVEL CONTRACT (MC-19 / the v4 release incident). Every other test in this package imports
 * the SOURCE, so a bug that only exists in the built bundle shipped without a red test: the MCP
 * SDK was bundled twice, a cross-chunk `instanceof` failed, and every 2026-era HTTP request
 * answered 500. And the fix committed as 49561f4 — a rejected argument answering a CODED
 * `ERR_INVALID_INPUT` instead of the SDK's plain-text "Input validation error" — can only be
 * confirmed end to end against the bundle a user actually runs.
 *
 * So this test spawns `dist/cli.js` as a real child process and speaks newline-delimited JSON-RPC
 * to its stdio by hand, the way a client does. The bundle is a build artifact: when it is missing
 * the test SKIPS with an explicit name (run `pnpm --filter @codai/axiom-mcp build`) rather than
 * passing on nothing.
 */
const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(here, "..", "dist", "cli.js");
const hasDist = existsSync(CLI);

/** How long one JSON-RPC round-trip may take before the test fails with the child's stderr. */
const REQUEST_TIMEOUT_MS = 30_000;

interface RpcError {
  code: number;
  message: string;
}

interface RpcMessage {
  jsonrpc?: string;
  id?: number;
  result?: unknown;
  error?: RpcError;
}

interface ParsedLine {
  /** The exact bytes of the line, before parsing — assertion (c) inspects this. */
  raw: string;
  msg: RpcMessage;
}

/** Await the child's exit, escalating to SIGKILL after `ms` so no process is left behind. */
async function waitForExit(child: ChildProcess, ms: number): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve();
    }, ms);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/**
 * Drives the child over raw stdio: newline-delimited JSON-RPC requests out, one JSON message per
 * newline back (the SDK's `serializeMessage` is `JSON.stringify(message) + "\n"`). Replies are
 * matched by `id`; nothing is inferred from timing.
 */
class StdioRpc {
  private buffer = "";
  private readonly waiters = new Map<number, (line: ParsedLine) => void>();
  private stderrText = "";

  constructor(private readonly child: ChildProcess) {
    const out = child.stdout;
    const err = child.stderr;
    if (out === null) throw new Error("mcp child has no stdout");
    out.setEncoding("utf8");
    out.on("data", (chunk: string) => this.onData(chunk));
    if (err !== null) {
      err.setEncoding("utf8");
      err.on("data", (chunk: string) => {
        this.stderrText += chunk;
      });
    }
  }

  get stderr(): string {
    return this.stderrText;
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let nl = this.buffer.indexOf("\n");
    while (nl >= 0) {
      const raw = this.buffer.slice(0, nl);
      this.buffer = this.buffer.slice(nl + 1);
      if (raw.trim() !== "") {
        const msg = JSON.parse(raw) as RpcMessage;
        const id = msg.id;
        if (typeof id === "number") {
          const waiter = this.waiters.get(id);
          if (waiter !== undefined) {
            this.waiters.delete(id);
            waiter({ raw, msg });
          }
        }
      }
      nl = this.buffer.indexOf("\n");
    }
  }

  send(message: unknown): void {
    this.child.stdin?.write(`${JSON.stringify(message)}\n`);
  }

  request(id: number, method: string, params?: unknown): Promise<ParsedLine> {
    return new Promise<ParsedLine>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(id);
        reject(new Error(`no reply to ${method} (id=${id}); child stderr:\n${this.stderrText}`));
      }, REQUEST_TIMEOUT_MS);
      this.waiters.set(id, (line) => {
        clearTimeout(timer);
        resolve(line);
      });
      const base = { jsonrpc: "2.0", id, method };
      this.send(params === undefined ? base : { ...base, params });
    });
  }
}

describe("dist-contract: the built bundle (dist/cli.js) speaks the wire for real", () => {
  // Skip reason: the built bundle IS the subject here, and building is a separate step. An absent
  // dist must be visible, never a silent pass.
  it.skipIf(!hasDist)(
    hasDist
      ? "raw 2025 JSON-RPC over stdio: 19 tools, inlined schemas, a rejected argument coded"
      : `SKIPPED: ${CLI} is not built — run \`pnpm --filter @codai/axiom-mcp build\``,
    async () => {
      const root = await mkdtemp(join(tmpdir(), "axiom-dist-root-"));
      const fakeHome = await mkdtemp(join(tmpdir(), "axiom-dist-home-"));
      // `--tools full` is the 19-tool catalogue (the CLI default is the 6-tool `core` set). A
      // private HOME/USERPROFILE keeps the child off this machine's ~/.axiom (as the source-level
      // cli tests do); AXIOM_GATE_DAEMON=0 keeps the gate daemon out of the run.
      const child = spawn(process.execPath, [CLI, "mcp", "--root", root, "--tools", "full"], {
        env: { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome, AXIOM_GATE_DAEMON: "0" },
        stdio: ["pipe", "pipe", "pipe"],
      });
      const rpc = new StdioRpc(child);
      try {
        // The one handshake a 2025-era client owes the server before it may ask for tools.
        const init = await rpc.request(1, "initialize", {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "axiom-dist-test", version: "0.0.0" },
        });
        expect(init.msg.error, `initialize failed; stderr:\n${rpc.stderr}`).toBeUndefined();
        rpc.send({ jsonrpc: "2.0", method: "notifications/initialized" });

        // (a) the catalogue: 19 tools, each advertising an object inputSchema.
        const listed = await rpc.request(2, "tools/list");
        expect(listed.msg.error, `tools/list failed; stderr:\n${rpc.stderr}`).toBeUndefined();
        const tools = (listed.msg.result as { tools?: unknown[] } | undefined)?.tools ?? [];
        expect(tools.length, `tools/list must return 19 tools; stderr:\n${rpc.stderr}`).toBe(19);
        for (const entry of tools) {
          const tool = entry as { name?: unknown; inputSchema?: unknown };
          expect(typeof tool.name, "every tool has a string name").toBe("string");
          const label = typeof tool.name === "string" ? tool.name : "?";
          expect(typeof tool.inputSchema, `${label}: inputSchema must be an object`).toBe("object");
          expect(tool.inputSchema, `${label}: inputSchema must not be null`).not.toBeNull();
        }

        // (b) the fix committed as 49561f4: a rejected argument is a CODED tool error, not the
        // SDK's plain-text "Input validation error". `axiom_plan_compile` requires `plan`; send {}.
        const call = await rpc.request(3, "tools/call", {
          name: "axiom_plan_compile",
          arguments: {},
        });
        const result = call.msg.result as
          | { isError?: boolean; structuredContent?: { code?: string } }
          | undefined;
        expect(result?.isError, `tools/call must be an error; stderr:\n${rpc.stderr}`).toBe(true);
        expect(
          result?.structuredContent?.code,
          `expected ERR_INVALID_INPUT; result was ${call.raw}`,
        ).toBe("ERR_INVALID_INPUT");

        // (c) every INPUT schema is self-contained. A client builds a call from it, and the shape
        // that made VS Code answer 400 was a `$ref` array unrolled into `{ "type": "array" }` with
        // no `items`. A recursive OUTPUT schema may still carry `$defs` — JSON Schema has no other
        // spelling for an AST — so the assertion is scoped to the input half;
        // `scripts/check-no-ref-on-wire.mjs` walks both halves and names the recursion it allows.
        for (const entry of tools) {
          const tool = entry as { name?: unknown; inputSchema?: unknown };
          const label = typeof tool.name === "string" ? tool.name : "?";
          const input = JSON.stringify(tool.inputSchema);
          expect(input.includes('"$ref"'), `${label}: inputSchema must not contain $ref`).toBe(
            false,
          );
          expect(input.includes('"$defs"'), `${label}: inputSchema must not contain $defs`).toBe(
            false,
          );
        }
      } finally {
        child.stdin?.end();
        child.kill();
        await waitForExit(child, 2_000);
        await rm(root, { recursive: true, force: true });
        await rm(fakeHome, { recursive: true, force: true });
      }
    },
    60_000,
  );
});
