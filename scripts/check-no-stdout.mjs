#!/usr/bin/env node
/**
 * check-no-stdout - MCP stdio servers own stdout for JSON-RPC. Any stray `console.log(` or
 * `process.stdout.write(` in library code corrupts the transport. Only `packages/mcp/src/cli.ts`,
 * `cli-main.ts` (the CLI verbs) and `sea.ts` (the single-executable entry, the same dispatch as
 * `cli.ts`) may write to stdout; everything else logs to stderr.
 *
 * The matcher follows the binding, not just the name: a stray write reached through a default
 * (`import csl from "node:console"`), namespace (`import * as csl`) or aliased named import
 * (`import { log as say } from "node:console"`) is caught too. `console.warn` / `console.error`
 * are the sanctioned stderr paths and never match. Root `scripts/**` is out of scope (guards print
 * to stdout by contract).
 *
 * Non-vacuous: `selfTest()` runs on every invocation, auditing a temp fixture tree (one file that
 * MUST be flagged, one clean control), so a matcher emptied by accident fails the guard.
 *
 * Usage: node scripts/check-no-stdout.mjs [--self-test] [--json] [--strict]
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  args,
  lineOf,
  REPO_ROOT,
  readText,
  rel,
  report,
  stripStringsAndComments,
  walk,
} from "./_guard-lib.mjs";

const NAME = "no-stdout";
const ALLOW = new Set([
  "packages/mcp/src/cli.ts",
  "packages/mcp/src/cli-main.ts",
  "packages/mcp/src/sea.ts",
]);
const DIRECT = /\b(console\.log|console\.info|console\.debug|process\.stdout\.write)\s*\(/g;

/** Bindings imported from `node:console` that write to stdout. */
function bindings(raw) {
  /** @type {{ local: string, kind: "named" | "ns" }[]} */
  const out = [];
  for (const m of raw.matchAll(
    /import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*["'](?:node:)?console["']/g,
  )) {
    for (const part of m[1].split(",")) {
      const [imported, alias] = part.trim().split(/\s+as\s+/);
      const name = imported?.trim();
      if (name === "log" || name === "info" || name === "debug") {
        out.push({ local: (alias ?? name).trim(), kind: "named" });
      }
    }
  }
  for (const m of raw.matchAll(
    /import\s+(\*\s+as\s+)?([A-Za-z_$][\w$]*)\s+from\s*["'](?:node:)?console["']/g,
  )) {
    out.push({ local: m[2], kind: "ns" });
  }
  return out;
}

/** All problems in one source. @param {string} raw */
export function scanText(raw) {
  const code = stripStringsAndComments(raw);
  const hits = [];
  for (const m of code.matchAll(DIRECT)) {
    hits.push({
      line: lineOf(code, m.index),
      why: `${m[1]}( writes to stdout - use console.error/warn`,
    });
  }
  for (const { local, kind } of bindings(raw)) {
    const re =
      kind === "named"
        ? new RegExp(`\\b${local}\\s*\\(`, "g")
        : new RegExp(`\\b${local}\\.(log|info|debug)\\s*\\(`, "g");
    for (const m of code.matchAll(re)) {
      hits.push({
        line: lineOf(code, m.index),
        why: `"${local}" (node:console) writes to stdout - use console.error/warn`,
      });
    }
  }
  return hits;
}

/** Scan every `.ts` under `dir`'s `src`, skipping `allow`; returns `{ files, problems }`. */
function auditDir(dir, allow = new Set()) {
  const problems = [];
  let files = 0;
  for (const file of walk(dir, (r) => /\/src\/.*\.ts$/.test(r))) {
    const r = rel(file);
    if (allow.has(r)) continue;
    files++;
    for (const h of scanText(readText(file))) problems.push(`${r}:${h.line}: ${h.why}`);
  }
  return { files, problems };
}

/** Write a temp fixture tree (one bad, one clean) and prove the scanner flags exactly the bad one. */
function selfTest() {
  const root = mkdtempSync(join(tmpdir(), "axiom-nostdout-"));
  try {
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(
      join(root, "src", "bad.ts"),
      [
        'import { log as say } from "node:console";',
        'import csl from "node:console";',
        "export function a() {",
        '  console.log("hi");',
        '  say("hi");',
        '  csl.debug("hi");',
        '  process.stdout.write("x");',
        "}",
      ].join("\n"),
    );
    writeFileSync(
      join(root, "src", "good.ts"),
      'export function a() { console.error("no"); console.warn("maybe"); }',
    );
    const { problems } = auditDir(root);
    const bad = problems.filter((p) => p.includes("bad.ts"));
    const good = problems.filter((p) => p.includes("good.ts"));
    const fail = [];
    if (bad.length < 4) fail.push(`fixture bad.ts produced ${bad.length} hits, want >= 4`);
    if (good.length !== 0) fail.push(`fixture good.ts produced ${good.length} hits, want 0`);
    return fail;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

if (args.has("--self-test")) {
  report(
    NAME,
    selfTest().map((b) => `self-test: ${b}`),
    { notes: ["self-test"] },
  );
}

const problems = selfTest().map((b) => `self-test: ${b}`);
const { files, problems: real } = auditDir(join(REPO_ROOT, "packages"), ALLOW);
problems.push(...real);

report(NAME, problems, {
  notes: [
    `${files} files scanned; self-test ${problems.some((p) => p.startsWith("self-test")) ? "FAILED" : "passed"}`,
  ],
  stats: { files },
});
