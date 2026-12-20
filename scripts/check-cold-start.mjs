#!/usr/bin/env node
/**
 * check-cold-start — `node packages/mcp/dist/cli.js --version` p50 ≤ 250 ms
 * over 7 sequential runs (PLAN.md D-11). Reported as measured, never estimated.
 *
 * Node startup dominates the budget, so a bare `node -e 0` is timed next to it: when the
 * machine itself is busy, a miss is reported "not judged" and never as a pass of the budget.
 * CI runs `--strict` and always judges.
 *
 * Skips with OK+note when dist is absent; `--strict` fails instead.
 */
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { exists, REPO_ROOT, report, STRICT } from "./_guard-lib.mjs";

const RUNS = 7;
const P50_LIMIT_MS = 250;
/** Median start of a bare `node -e 0` above which a local run is "not judged" (same threshold
 * and reasoning as check-gate-latency): a busy machine says nothing about a cold-start budget. */
const LOADED_BASELINE_MS = 90;
const BASELINE_RUNS = 7;
const target = join(REPO_ROOT, "packages", "mcp", "dist", "cli.js");

function baselineP50() {
  const samples = [];
  for (let i = 0; i < BASELINE_RUNS; i++) {
    const t0 = process.hrtime.bigint();
    spawnSync(process.execPath, ["-e", "0"], { cwd: REPO_ROOT, timeout: 10_000 });
    samples.push(Number(process.hrtime.bigint() - t0) / 1e6);
  }
  samples.sort((a, b) => a - b);
  return samples[Math.floor(samples.length / 2)] ?? 0;
}

if (!exists(target)) {
  report("cold-start", STRICT ? ["packages/mcp/dist/cli.js missing — run pnpm build first"] : [], {
    notes: ["skipped: packages/mcp/dist/cli.js not built"],
    skipped: true,
  });
}

const samples = [];
const problems = [];
for (let i = 0; i < RUNS; i++) {
  const t0 = process.hrtime.bigint();
  const r = spawnSync(process.execPath, [target, "--version"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 10_000,
  });
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  if (r.status !== 0) {
    problems.push(
      `run ${i + 1}: exit ${r.status ?? r.signal} — ${(r.stderr || r.stdout || "").trim().split("\n")[0]}`,
    );
    break;
  }
  samples.push(ms);
}

if (problems.length === 0) {
  const sorted = [...samples].sort((a, b) => a - b);
  const p50 = sorted[Math.floor(sorted.length / 2)];
  const max = sorted[sorted.length - 1];
  const baseline = baselineP50();
  const line = `p50 ${p50.toFixed(0)} ms, max ${max.toFixed(0)} ms over ${RUNS} runs; bare node p50 ${baseline.toFixed(0)} ms`;
  const stats = {
    p50Ms: p50,
    maxMs: max,
    baselineP50Ms: baseline,
    samplesMs: samples.map((s) => Math.round(s)),
  };
  if (p50 > P50_LIMIT_MS && !STRICT && baseline > LOADED_BASELINE_MS) {
    report("cold-start", [], {
      notes: [
        `NOT JUDGED: machine under load (bare node needs ${baseline.toFixed(0)} ms > ${LOADED_BASELINE_MS} ms to start) \u2014 ${line}; CI judges with --strict`,
      ],
      stats,
    });
  } else if (p50 > P50_LIMIT_MS) {
    problems.push(
      `cold start p50 ${p50.toFixed(0)} ms > ${P50_LIMIT_MS} ms (max ${max.toFixed(0)} ms; bare node p50 ${baseline.toFixed(0)} ms)`,
    );
  } else {
    report("cold-start", problems, { notes: [line], stats });
  }
}
report("cold-start", problems);
