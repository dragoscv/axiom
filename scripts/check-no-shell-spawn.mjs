#!/usr/bin/env node
/**
 * check-no-shell-spawn - v1 spawned `git` with `shell: true` and a user-supplied branch name
 * (command injection). The ban, enforced over `packages/<pkg>/src`:
 *   - `shell: true` anywhere in code;
 *   - a string-parsed command API: `exec` / `execSync` from `node:child_process`, reached by its
 *     binding - a plain `import { exec }`, an alias (`import { exec as run }`) or a default /
 *     namespace import (`cp.exec(...)`). `execFile` / `spawn` with an args array are fine.
 *
 * The matcher is REAL import-binding analysis, not a name heuristic: it reads the import
 * declarations from the raw text (the specifier is a string) and follows each local binding to
 * its calls in the comment- and string-stripped code.
 *
 * Non-vacuous: `selfTest()` runs on every invocation and audits a temp fixture tree written by
 * the test itself - one file that MUST be flagged and one clean control - so a matcher that was
 * silently emptied fails the guard. `--self-test` runs just that.
 *
 * Usage: node scripts/check-no-shell-spawn.mjs [--self-test] [--json] [--strict]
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

const NAME = "no-shell-spawn";

/** Local bindings that resolve to the banned string-parsed APIs. */
function bindings(raw) {
  /** @type {{ local: string, imported: string }[]} */
  const out = [];
  for (const m of raw.matchAll(
    /import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*["'](?:node:)?child_process["']/g,
  )) {
    for (const part of m[1].split(",")) {
      const [imported, alias] = part.trim().split(/\s+as\s+/);
      if (imported) out.push({ local: (alias ?? imported).trim(), imported: imported.trim() });
    }
  }
  for (const m of raw.matchAll(
    /import\s+(\*\s+as\s+)?([A-Za-z_$][\w$]*)\s+from\s*["'](?:node:)?child_process["']/g,
  )) {
    out.push({ local: m[2], imported: "*" });
  }
  return out;
}

/** All problems in one source. @param {string} raw */
export function scanText(raw) {
  const code = stripStringsAndComments(raw);
  const hits = [];
  for (const m of code.matchAll(/\bshell\s*:\s*true\b/g)) {
    hits.push({ line: lineOf(code, m.index), why: "shell: true is banned - pass an args array" });
  }
  const b = bindings(raw);
  for (const { local, imported } of b) {
    if (imported === "exec" || imported === "execSync") {
      hits.push({
        line: lineOf(raw, raw.indexOf("child_process")),
        why: `imports ${imported} as "${local}" from child_process - use execFile/spawn`,
      });
      const call = new RegExp(`\\b${local.replace(/[$]/g, "\\$")}\\s*\\(`, "g");
      for (const m of code.matchAll(call)) {
        hits.push({
          line: lineOf(code, m.index),
          why: `"${local}" is ${imported}( - a shell string; use execFile/spawn`,
        });
      }
    } else if (imported === "*") {
      const call = new RegExp(`\\b${local}\\.(exec|execSync)\\s*\\(`, "g");
      for (const m of code.matchAll(call)) {
        hits.push({
          line: lineOf(code, m.index),
          why: `${local}.${m[1]}( parses a shell string - use execFile/spawn`,
        });
      }
    }
  }
  if (/promisify\(\s*exec\s*\)/.test(code)) {
    hits.push({
      line: lineOf(code, code.indexOf("promisify")),
      why: "promisify(exec) parses a shell string",
    });
  }
  return hits;
}

/** Scan every `.ts` under `dir`'s `src`; returns `{ files, problems }`. */
function auditDir(dir) {
  const problems = [];
  let files = 0;
  for (const file of walk(dir, (r) => /\/src\/.*\.ts$/.test(r))) {
    files++;
    const r = rel(file);
    for (const h of scanText(readText(file))) problems.push(`${r}:${h.line}: ${h.why}`);
  }
  return { files, problems };
}

/** Write a temp fixture tree (one bad, one clean) and prove the scanner flags exactly the bad one. */
function selfTest() {
  const root = mkdtempSync(join(tmpdir(), "axiom-noshell-"));
  try {
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(
      join(root, "src", "bad.ts"),
      [
        'import { exec as run } from "node:child_process";',
        'import cp from "node:child_process";',
        "export function a(c: string) {",
        `  run(\`git checkout \${c}\`);`,
        '  cp.execSync("rm -rf /", { shell: true });',
        "}",
      ].join("\n"),
    );
    writeFileSync(
      join(root, "src", "good.ts"),
      [
        'import { execFile } from "node:child_process";',
        'export function a() { execFile("git", ["status"]); }',
      ].join("\n"),
    );
    const { problems } = auditDir(root);
    const bad = problems.filter((p) => p.includes("bad.ts"));
    const good = problems.filter((p) => p.includes("good.ts"));
    const fail = [];
    if (bad.length < 3) fail.push(`fixture bad.ts produced ${bad.length} hits, want >= 3`);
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
const { files, problems: real } = auditDir(join(REPO_ROOT, "packages"));
problems.push(...real);

report(NAME, problems, {
  notes: [
    `${files} files scanned; self-test ${problems.some((p) => p.startsWith("self-test")) ? "FAILED" : "passed"}`,
  ],
  stats: { files },
});
