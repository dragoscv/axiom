import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { CheckRef } from "@codai/axiom-schema";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GUARD_POOL_SIZE, runChecks } from "../run.js";
import { makeBundle, profileWith } from "../test-helpers.test-helpers.js";
import { GuardExternalParams, guardEnv, parseLegacyText, resolveGuardCommand } from "./guard.js";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "__fixtures__", "guards");

/** Wall-clock upper bound, ×5 on CI or a loaded box (AXIOM_LOADED_BOX). */
const perfBound = (ms: number): number =>
  ms * (process.env.CI || process.env.AXIOM_LOADED_BOX ? 5 : 1);

/**
 * Load-aware wall-clock budget — a budget, never an assertion.
 *
 * Measured 2026-11-29: at the default `pnpm test` parallelism on a busy machine
 * "stdin: none → guard sees empty stdin" and "legacy text is rejected unless legacyText: true"
 * hit vitest's 5 s default `testTimeout` ("Test timed out in 5000ms", never a wrong verdict);
 * each spawns a child guard process per call. The same file passes alone on an idle slot, so the
 * budget fit an idle machine only.
 *
 * Mirrors scripts/check-cold-start.mjs / scripts/check-gate-latency.mjs: time a bare `node -e 0`
 * (7 runs, median) and scale the budget by how slow the machine itself is. A 60 ms median is an
 * idle box (factor 1); anything above scales the budget, capped at 8. Assertions are never scaled.
 */
function nodeStartMedianMs(): number {
  const samples: number[] = [];
  for (let i = 0; i < 7; i++) {
    const t0 = performance.now();
    spawnSync(process.execPath, ["-e", "0"], { timeout: 10_000 });
    samples.push(performance.now() - t0);
  }
  samples.sort((a, b) => a - b);
  return samples[Math.floor(samples.length / 2)] ?? 0;
}

/** Wall-clock budget multiplier: 1 when `node -e 0` starts in ≤ 60 ms, up to 8 on a loaded box. */
const LOAD_FACTOR = Math.min(8, Math.max(1, nodeStartMedianMs() / 60));
/** vitest's default `testTimeout` (packages/checks/vitest.config.ts sets none), scaled by the load. */
const TIMEOUT_MS = 5_000 * LOAD_FACTOR;

// Budgets are raised here for the whole file. A per-test third `it(...)` argument was deliberately
// not used: Biome only hugs the 2-argument `it(name, async () => {})` test-call shape, so any third
// argument makes it expand the call and re-indent the body — rewriting the assertions this change
// must leave byte-identical. `vi.setConfig` touches no test body, and on an idle box TIMEOUT_MS
// equals vitest's 5 s default, so nothing changes there.
vi.setConfig({ testTimeout: TIMEOUT_MS });

let root: string;
let outside: string;

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "axiom-guard-")));
  await mkdir(join(root, "scripts"), { recursive: true });
  await cp(FIXTURES, join(root, "scripts"), { recursive: true });
  outside = join(root, "..", "axiom-guard-outside.mjs");
  await writeFile(outside, "process.stdout.write(JSON.stringify({ ok: true }));\n");
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(outside, { force: true });
});

const bundle = makeBundle([{ path: "src/a.ts", content: "x" }]);

function guardCheck(id: string, params: Record<string, unknown>): CheckRef {
  return { id, predicate: "guard.external", params: params as never, severity: "error" };
}

async function run(
  params: Record<string, unknown>,
  opts: { allowGuards?: boolean; profileAllows?: boolean; allowlist?: string[] } = {},
) {
  return runChecks({
    bundle,
    root,
    profile: profileWith([guardCheck("g", params)], { allowGuards: opts.profileAllows ?? true }),
    allowGuards: opts.allowGuards ?? true,
    guardAllowlist: opts.allowlist ?? [],
  });
}

const code = (r: Awaited<ReturnType<typeof run>>) => r.findings[0]?.facts.code;

describe("guard.external gating", () => {
  it("is disabled by default: server flag off → error finding, nothing spawned", async () => {
    const r = await run({ command: "ok.mjs" }, { allowGuards: false });
    expect(r.verdict).toBe("error");
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]?.id).toBe("g");
    expect(code(r)).toBe("ERR_FACT_DISABLED");
    expect(r.providers.find((p) => p.name === "guard")?.status).toBe("error");
  });
  it("profile forbids guards → error even when the server allows", async () => {
    const r = await run({ command: "ok.mjs" }, { profileAllows: false });
    expect(r.verdict).toBe("error");
    expect(code(r)).toBe("ERR_FACT_DISABLED");
    expect(r.providers.find((p) => p.name === "guard")?.status).toBe("error");
  });
  it("no root → disabled", async () => {
    const r = await runChecks({
      bundle,
      profile: profileWith([guardCheck("g", { command: "ok.mjs" })], { allowGuards: true }),
      allowGuards: true,
    });
    expect(r.verdict).toBe("error");
    expect(code(r)).toBe("ERR_FACT_DISABLED");
  });
  it("no guard checks → provider skipped", async () => {
    const r = await runChecks({ bundle, root, profile: profileWith([]), allowGuards: true });
    expect(r.providers.find((p) => p.name === "guard")?.status).toBe("skipped");
  });
});

describe("guard.external command resolution", () => {
  it("relative with .. is rejected", async () => {
    const r = await run({ command: "../axiom-guard-outside.mjs" });
    expect(r.verdict).toBe("error");
    expect(code(r)).toBe("ERR_PREDICATE_PARAMS");
    expect(r.findings[0]?.facts.command).toBe("../axiom-guard-outside.mjs");
  });
  it("relative escaping scripts/ via a sibling dir is rejected", async () => {
    await mkdir(join(root, "other"), { recursive: true });
    await writeFile(join(root, "other", "x.mjs"), "");
    const r = await run({ command: "scripts/../other/x.mjs" });
    expect(code(r)).toBe("ERR_PREDICATE_PARAMS");
  });
  it("absolute path not in the allowlist is rejected", async () => {
    const abs = join(root, "scripts", "ok.mjs");
    const r = await run({ command: abs });
    expect(r.verdict).toBe("error");
    expect(code(r)).toBe("ERR_PREDICATE_PARAMS");
    expect(r.findings[0]?.facts.command).toBe(abs);
  });
  it("absolute path in the allowlist runs", async () => {
    const abs = join(root, "scripts", "ok.mjs");
    const r = await run({ command: abs }, { allowlist: [abs] });
    expect(r.verdict).toBe("pass");
  });
  it("missing relative file is rejected", async () => {
    const r = await run({ command: "nope.mjs" });
    expect(code(r)).toBe("ERR_PREDICATE_PARAMS");
  });
  it("relative non-script extension is rejected", async () => {
    await writeFile(join(root, "scripts", "x.exe"), "");
    const r = await run({ command: "x.exe" });
    expect(code(r)).toBe("ERR_PREDICATE_PARAMS");
    expect(r.findings[0]?.facts.command).toBe("x.exe");
    const res = await resolveGuardCommand("x.exe", [], root, []);
    expect("file" in res).toBe(false);
  });
  it("scripts/ prefix is accepted and resolves to node", async () => {
    const res = await resolveGuardCommand("scripts/ok.mjs", ["--x"], root, []);
    expect("file" in res && res.file).toBe(process.execPath);
    expect("argv" in res && res.argv.slice(1)).toEqual(["--x"]);
  });
  it(".ps1 resolves to pwsh -File", async () => {
    await writeFile(join(root, "scripts", "g.ps1"), "");
    const res = await resolveGuardCommand("g.ps1", [], root, []);
    expect("file" in res && res.file).toBe("pwsh");
    expect("argv" in res && res.argv.slice(0, 4)).toEqual([
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
    ]);
  });
});

describe("guard.external output mapping", () => {
  it("ok.mjs → pass, no findings, guard provider ok", async () => {
    const r = await run({ command: "ok.mjs" });
    expect(r.verdict).toBe("pass");
    expect(r.findings).toEqual([]);
    expect(r.providers.find((p) => p.name === "guard")?.status).toBe("ok");
  });
  it("A1-10: fail.mjs (exit 1 + valid JSON) → ERR_GUARD_OUTPUT, never a pass", async () => {
    const r = await run({ command: "fail.mjs" });
    expect(r.verdict).toBe("error");
    const ev = r.findings[0]?.facts.evidence as { exitCode: number; stdout: string };
    expect(ev.exitCode).toBe(1);
    expect(r.findings).toHaveLength(1);
    expect(code(r)).toBe("ERR_GUARD_OUTPUT");
    expect(r.providers.find((p) => p.name === "guard")?.status).toBe("error");
    // the raw process evidence stays attached for audit (S-408)
    expect(ev.stdout).toContain('"lint.todo"');
  });
  it("A1-10: ok-then-crash.mjs (exit 3, ok:true on stdout) → ERR_GUARD_OUTPUT", async () => {
    const r = await run({ command: "ok-then-crash.mjs" });
    expect(r.verdict).toBe("error");
    expect(code(r)).toBe("ERR_GUARD_OUTPUT");
    const ev = r.findings[0]?.facts.evidence as { exitCode: number };
    expect(ev.exitCode).toBe(3);
  });
  it("bad-output.mjs (exit 0, non-JSON) → ERR_GUARD_OUTPUT, fail closed", async () => {
    const r = await run({ command: "bad-output.mjs" });
    expect(r.verdict).toBe("error");
    expect(code(r)).toBe("ERR_GUARD_OUTPUT");
    const ev = r.findings[0]?.facts.evidence as { exitCode: number; stdout: string };
    expect(ev.exitCode).toBe(0);
    expect(ev.stdout).toMatch(/hello/);
  });
  it("exit1-nojson.mjs → ERR_GUARD_OUTPUT with stderr tail", async () => {
    const r = await run({ command: "exit1-nojson.mjs" });
    expect(r.verdict).toBe("error");
    expect(code(r)).toBe("ERR_GUARD_OUTPUT");
    const ev = r.findings[0]?.facts.evidence as { exitCode: number; stderr: string };
    expect(ev.exitCode).toBe(1);
    expect(ev.stderr).toMatch(/boom: something broke/);
  });
  it("hang.mjs with timeoutMs 500 → ERR_GUARD_TIMEOUT", async () => {
    const t0 = Date.now();
    const r = await run({ command: "hang.mjs", timeoutMs: 500 });
    expect(Date.now() - t0).toBeLessThan(perfBound(10_000));
    expect(r.verdict).toBe("error");
    expect(code(r)).toBe("ERR_GUARD_TIMEOUT");
    expect(r.findings[0]?.facts.timeoutMs).toBe(500);
  });
  it("timeoutMs accepts up to 15 min (S-406) and rejects above", () => {
    expect(
      GuardExternalParams.safeParse({ command: "x.mjs", timeoutMs: 15 * 60_000 }).success,
    ).toBe(true);
    expect(
      GuardExternalParams.safeParse({ command: "x.mjs", timeoutMs: 15 * 60_000 + 1 }).success,
    ).toBe(false);
  });
  it("aborting the runner signal kills hang.mjs → ERR_TASK_CANCELLED, well before timeoutMs", async () => {
    const controller = new AbortController();
    const t0 = Date.now();
    const p = runChecks({
      bundle,
      root,
      profile: profileWith([guardCheck("g", { command: "hang.mjs", timeoutMs: 60_000 })], {
        allowGuards: true,
      }),
      allowGuards: true,
      guardAllowlist: [],
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 300);
    const r = await p;
    expect(Date.now() - t0).toBeLessThan(perfBound(10_000));
    expect(r.verdict).toBe("error");
    expect(code(r)).toBe("ERR_TASK_CANCELLED");
  });
  it("an already-aborted signal never spawns the guard", async () => {
    const controller = new AbortController();
    controller.abort();
    const r = await runChecks({
      bundle,
      root,
      profile: profileWith([guardCheck("g", { command: "ok.mjs" })], { allowGuards: true }),
      allowGuards: true,
      guardAllowlist: [],
      signal: controller.signal,
    });
    expect(code(r)).toBe("ERR_TASK_CANCELLED");
  });
  it("echo-stdin.mjs receives the JCS bundle and AXIOM_* env", async () => {
    const r = await run({ command: "echo-stdin.mjs" });
    expect(r.verdict).toBe("pass");
    expect(r.findings).toEqual([]);
  });
  it("stdin: none → guard sees empty stdin", async () => {
    const r = await run({ command: "echo-stdin.mjs", stdin: "none" });
    expect(r.verdict).toBe("fail");
    // the guard's own finding is passed through verbatim (id + message are the guard's contract)
    expect(r.findings[0]).toMatchObject({ id: "stdin", message: "not json" });
  });
  it("env is scrubbed (SECRET_X dropped) and params.env passes through", async () => {
    process.env.SECRET_X = "leak";
    try {
      const r = await run({ command: "env-leak.mjs", env: { GUARD_EXTRA: "yes" } });
      expect(r.verdict).toBe("pass");
    } finally {
      delete process.env.SECRET_X;
    }
    const r2 = await run({ command: "env-leak.mjs" });
    expect(r2.verdict).toBe("fail");
    expect(r2.findings[0]).toMatchObject({ id: "env", message: "GUARD_EXTRA missing" });
  });
  it("guardEnv keeps only the whitelist, strips NODE_OPTIONS", () => {
    const e = guardEnv({ A: "1" }, "sha256:x", "/r", {
      PATH: "p",
      SECRET: "s",
      NODE_OPTIONS: "--inspect",
      Path: "q",
    });
    expect(e).toEqual({
      PATH: "p",
      Path: "q",
      A: "1",
      AXIOM_MANIFEST_DIGEST: "sha256:x",
      AXIOM_ROOT: "/r",
      NODE_OPTIONS: "",
    });
  });
  it("legacy text is rejected unless legacyText: true", async () => {
    const r = await run({ command: "legacy.mjs" });
    expect(code(r)).toBe("ERR_GUARD_OUTPUT");
    const r2 = await run({ command: "legacy.mjs", legacyText: true });
    expect(r2.verdict).toBe("fail");
    expect(r2.findings).toHaveLength(1);
    expect(r2.findings[0]?.id).toBe("b");
    expect(r2.findings[0]?.message).toBe("reason here");
  });
  it("parseLegacyText: all OK → ok:true; no recognised lines → undefined", () => {
    expect(parseLegacyText("OK    a\nOK    b\n")).toEqual({ ok: true, findings: [] });
    expect(parseLegacyText("random\n")).toBeUndefined();
    expect(parseLegacyText("FAIL  x\n")?.findings[0]?.message).toBe("guard failed");
  });
  it("parseLegacyText: FAIL line edge cases and a pathological line stay linear", () => {
    expect(parseLegacyText("FAILED  x\n")).toBeUndefined();
    expect(parseLegacyText("FAIL\n")).toBeUndefined();
    expect(parseLegacyText("FAIL  : no id\n")).toBeUndefined();
    expect(parseLegacyText("FAIL\tid: a: b\n")?.findings[0]).toMatchObject({
      id: "id",
      message: "a: b",
    });
    const t0 = performance.now();
    const r = parseLegacyText(`FAIL ${" ".repeat(100_000)}x${" ".repeat(100_000)}`);
    expect(r?.findings[0]?.id).toBe("x");
    expect(performance.now() - t0).toBeLessThan(perfBound(1_000));
  });
  it("cwd: staging without a staging dir → params error", async () => {
    const r = await run({ command: "ok.mjs", cwd: "staging" });
    expect(code(r)).toBe("ERR_PREDICATE_PARAMS");
  });
  it("A1-10/A1-23: a non-provider guard finding keeps its own severity, the CheckRef may only tighten", async () => {
    // env-leak.mjs exits 0 and reports ok:false with one finding (no exit-code involvement).
    const withSeverity = (severity: "error" | "warn") =>
      runChecks({
        bundle,
        root,
        allowGuards: true,
        profile: profileWith(
          [
            {
              id: "g",
              predicate: "guard.external",
              params: { command: "env-leak.mjs" } as never,
              severity,
            },
          ],
          { allowGuards: true },
        ),
      });
    const strict = await withSeverity("error");
    expect(strict.verdict).toBe("fail");
    expect(strict.findings[0]?.id).toBe("env");
    const warn = await withSeverity("warn");
    expect(warn.verdict).toBe("pass");
    expect(warn.findings.every((f) => f.severity === "warn")).toBe(true);
  });
});

describe("guard.external pool", () => {
  it(`runs 6 guards with at most ${GUARD_POOL_SIZE} concurrent`, async () => {
    const counter = join(root, "counter");
    await rm(counter, { recursive: true, force: true });
    const checks = Array.from({ length: 6 }, (_, i) =>
      guardCheck(`g${i}`, { command: "concurrent.mjs", env: { GUARD_COUNTER_DIR: counter } }),
    );
    const r = await runChecks({
      bundle,
      root,
      allowGuards: true,
      profile: profileWith(checks, { allowGuards: true }),
    });
    expect(r.verdict).toBe("pass");
    const peaks = await Promise.all(
      (await readdir(counter))
        .filter((f) => f.startsWith("peak-"))
        .map(async (f) => Number(await readFile(join(counter, f), "utf8"))),
    );
    expect(peaks).toHaveLength(6);
    expect(Math.max(...peaks)).toBeLessThanOrEqual(GUARD_POOL_SIZE);
    if (GUARD_POOL_SIZE > 1) expect(Math.max(...peaks)).toBeGreaterThan(1);
  });
});
