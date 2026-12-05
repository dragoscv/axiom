/**
 * Vitest driver for the public hook conformance suite (`hook.ts`). The real run needs the BUILT
 * `packages/mcp/dist/cli.js`; without it the pure structural checks still run and the spawn tests
 * SKIP with an explicit name (a missing dist is loud in CI, which builds first).
 */
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  HOOK_CASES,
  HOOK_FORMATS,
  type HookCase,
  judge,
  readDecision,
  runHookCase,
  summarizeHooks,
  withRoot,
} from "./hook.js";
import { MCP_CLI } from "./run.js";

function mustCase(name: string): HookCase {
  const c = HOOK_CASES.find((x) => x.name === name);
  if (c === undefined) throw new Error(`no hook case named ${name}`);
  return c;
}

describe("hook conformance table (structure)", () => {
  it("has unique case names and a case for every harness format", () => {
    const names = HOOK_CASES.map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
    // Every gate format is exercised by at least one DENY case (the case that must be provable).
    const denyFormats = new Set(
      HOOK_CASES.filter((c) => c.expect.decision === "deny").map((c) => c.format),
    );
    for (const f of HOOK_FORMATS) expect(denyFormats.has(f), f).toBe(true);
  });

  it("contains allow, deny and ask cases, and every format value is a real one", () => {
    const decisions = new Set(HOOK_CASES.map((c) => c.expect.decision));
    expect(decisions.has("allow")).toBe(true);
    expect(decisions.has("deny")).toBe(true);
    expect(decisions.has("ask")).toBe(true);
    for (const c of HOOK_CASES) {
      expect(HOOK_FORMATS.includes(c.format), `${c.name}: ${c.format}`).toBe(true);
      expect([0, 2]).toContain(c.expect.exit);
      expect(c.note.length).toBeGreaterThan(10);
    }
  });

  it("withRoot replaces the {{ROOT}} token everywhere and leaves other strings alone", () => {
    const out = withRoot(
      { a: "{{ROOT}}/.env", b: ["{{ROOT}}", "keep"], c: { d: "{{ROOT}}", e: "keep" } },
      "R:/tmp",
    );
    expect(out).toEqual({ a: "R:/tmp/.env", b: ["R:/tmp", "keep"], c: { d: "R:/tmp", e: "keep" } });
  });

  it("readDecision reads a synthetic document without a live CLI", () => {
    // Combined document -> deny.
    const combined = mustCase("deny-auto");
    expect(
      readDecision(combined, {
        name: combined.name,
        exitCode: 0,
        stdout: JSON.stringify({
          hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny" },
          permissionDecision: "deny",
        }),
        stderr: "",
      }),
    ).toBe("deny");
    // Exit-code-only harness: exit 2 is a deny, exit 0 an allow.
    const kiro = mustCase("deny-kiro");
    expect(readDecision(kiro, { name: kiro.name, exitCode: 2, stdout: "", stderr: "" })).toBe(
      "deny",
    );
    expect(readDecision(kiro, { name: kiro.name, exitCode: 0, stdout: "", stderr: "" })).toBe(
      "allow",
    );
    // Empty stdout on a JSON harness is an allow.
    const claude = mustCase("allow-claude");
    expect(readDecision(claude, { name: claude.name, exitCode: 0, stdout: "", stderr: "" })).toBe(
      "allow",
    );
  });

  it("judge can fail: a flipped expectation is rejected", () => {
    const c = mustCase("deny-auto");
    const result = {
      name: c.name,
      exitCode: 0,
      stdout: JSON.stringify({
        hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny" },
        permissionDecision: "deny",
        axiom: { verdict: "deny", code: "path.deny" },
      }),
      stderr: "",
    };
    expect(judge(c, result).ok).toBe(true);
    const flipped: HookCase = { ...c, expect: { ...c.expect, decision: "allow" } };
    const j = judge(flipped, result);
    expect(j.ok).toBe(false);
    expect(j.failures.join("; ")).toContain("decision");
  });
});

const built = existsSync(MCP_CLI);

// Skip SKIPS loudly: the dist is a build artifact, absent until `pnpm build` (CI builds first).
describe.skipIf(!built)("hook conformance against the BUILT dist/cli.js", () => {
  it("every case matches its expected decision, exit code and document shape", async () => {
    const results = [];
    for (const c of HOOK_CASES) {
      const r = await runHookCase(c);
      results.push(r);
      const j = judge(c, r);
      expect(j.failures, `${c.name}: ${r.stderr}`).toEqual([]);
    }
    // eslint-disable-next-line no-console -- the summary is the artifact of this suite
    console.error(summarizeHooks(results));
  });

  it("proves non-vacuity: a deny payload IS denied and a flipped expectation fails", async () => {
    const c = mustCase("deny-claude");
    const r = await runHookCase(c);
    // A: the real case holds — the payload that should be denied IS denied.
    expect(r.exitCode).toBe(0);
    expect(readDecision(c, r)).toBe("deny");
    expect(judge(c, r).failures).toEqual([]);
    // B: change ONE expectation; the suite must now fail on the SAME real output.
    const flipped: HookCase = { ...c, expect: { ...c.expect, decision: "allow" } };
    const j = judge(flipped, r);
    expect(j.ok).toBe(false);
    expect(j.failures.join("; ")).toContain("decision");
  });
});
