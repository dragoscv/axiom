#!/usr/bin/env node
/**
 * check-major-pin — AXIOM 4.0 (S-1428, contract §9). Nobody hard-codes a version or a
 * major (`@2`, `@3`, `v2`, `3.0.0`):
 *
 *   - runtime code reads the tool version from `packages/mcp/src/version.ts`
 *     (`PACKAGE_VERSION`); a module that needs it must import it, never bake a literal;
 *   - generated files and docs carry the release-selector placeholder (or a `<...>` token),
 *     so an `npx -y @codai/axiom-mcp@2` written into a guide does not silently outlive the
 *     release that changed the major.
 *
 * Two high-signal rules, each naming the offending file:line:
 *   R1  the tool-version constant `AXIOM_VERSION` bound to a literal SemVer in a package's `src`
 *       TypeScript (tests excluded) - e.g. `export const AXIOM_VERSION: string = "2.0.0";`.
 *       Thresholds (`POST_MIN_VERSION`), spec versions (`CODAI_TOOLS_SPEC_VERSION`) and
 *       per-emitter versions are a different thing and are deliberately out of scope.
 *   R2  an axiom npm package pinned to a concrete version/major (`@codai/axiom-mcp@2`) in source
 *       (comments and tests excluded) or in a doc. A `@<major of AXIOM_VERSION>` template or a
 *       `@latest` token does not match.
 *
 * A bare protocol identifier such as `axiom.dev/v2` is NOT a tool version and is never matched.
 * Released-version citations that are history (`CHANGELOG.md`, `docs/archive/`, `docs/research/`,
 * `.changeset/`) are skipped.
 *
 * KNOWN_DRIFT is the ratchet the repo uses elsewhere (see `check-vacuous-assertions.mjs`): the
 * hits that already exist and are reported to their owners. A file may not EXCEED its cap (a new
 * hit fails), and a file below its cap prints a note to lower it - the cap can only shrink.
 *
 * Non-vacuous: the scanners are proved by a self-test (fixtures that MUST fail) on every run.
 *
 * Usage: node scripts/check-major-pin.mjs [--self-test] [--json] [--strict]
 */
import { join } from "node:path";
import {
  args,
  lineOf,
  REPO_ROOT,
  readText,
  rel,
  report,
  stripComments,
  walk,
} from "./_guard-lib.mjs";

const NAME = "major-pin";

/** Released-version citations that are history, not a promise about the future. */
const HISTORY =
  /(?:^|\/)CHANGELOG\.mdx?$|(?:^|\/)docs\/(?:archive|research)\/|(?:^|\/)\.changeset\//;

/** R1: the tool-version constant, bound to a literal SemVer (`: string =` annotation allowed). */
const AXIOM_VERSION_LITERAL =
  /\bAXIOM_VERSION\b\s*(?::\s*[^=\n]{0,48})?=\s*["'`]v?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)["'`]/g;

/** R2: an axiom npm package pinned to a concrete version/major (`@codai/axiom-mcp@2`). */
const NPM_PIN = /@codai\/axiom[a-z0-9-]*@v?(\d+(?:\.\d+){0,2})(?![0-9A-Za-z.-])/g;

/**
 * Current, known hits - a ratchet. Key = repo-relative path, value = the counts per rule. Known
 * offenders are reported to their owners (see the guard report); the cap is lowered as they fix.
 * @type {Map<string, { v?: number, pin?: number }>}
 */
const KNOWN_DRIFT = new Map([
  // R1: the documented library fallback in `plan`; the CLI and MCP server pass the real version.
  ["packages/plan/src/compile.ts", { v: 1 }],
]);

/** R1 hits in `src`. @param {string} src */
export function scanVersionLiterals(src) {
  const out = [];
  AXIOM_VERSION_LITERAL.lastIndex = 0;
  for (const m of src.matchAll(AXIOM_VERSION_LITERAL)) {
    out.push({
      line: lineOf(src, m.index),
      why: `AXIOM_VERSION = "${m[1]}" hard-codes the tool version - import PACKAGE_VERSION from packages/mcp/src/version.ts`,
    });
  }
  return out;
}

/** R2 hits in a source (comments already stripped) or doc body. @param {string} src */
export function scanNpmPins(src) {
  const out = [];
  NPM_PIN.lastIndex = 0;
  for (const m of src.matchAll(NPM_PIN)) {
    out.push({
      line: lineOf(src, m.index),
      why: `pins an axiom package to @${m[1]} - use @<major of AXIOM_VERSION> (the release placeholder)`,
    });
  }
  return out;
}

function selfTest() {
  const cases = [
    ['export const AXIOM_VERSION: string = "2.0.0";', scanVersionLiterals, 1],
    ['const bundledVersion = readVersion(dir) ?? "0.0.0";', scanVersionLiterals, 0],
    ["const PACKAGE_VERSION = readVersion();", scanVersionLiterals, 0],
    ['const POST_MIN_VERSION = "2.6.0";', scanVersionLiterals, 0], // a threshold, not the tool version
    ['"npx -y @codai/axiom-mcp@2 mcp"', scanNpmPins, 1],
    ['"npx -y @codai/axiom-mcp@3 mcp"', scanNpmPins, 1],
    [`", \`@codai/axiom-mcp@\${major}\`)"`, scanNpmPins, 0],
    ['"@codai/axiom-mcp@<major of AXIOM_VERSION>"', scanNpmPins, 0],
    ['"axiom.dev/v2"', scanNpmPins, 0],
    ['"@codai/axiom-schema@2.7.0"', scanNpmPins, 1],
  ];
  const bad = [];
  for (const [text, scan, want] of cases) {
    const got = scan(text).length;
    if (got !== want) bad.push(`"${text}" -> ${got} hits, want ${want}`);
  }
  return bad;
}

if (args.has("--self-test")) {
  report(
    NAME,
    selfTest().map((b) => `self-test: ${b}`),
    { notes: ["self-test"] },
  );
}

const selfTestFailed = selfTest();
const problems = selfTestFailed.map((b) => `self-test: ${b}`);
const notes = [];

/** Apply the KNOWN_DRIFT ratchet for one file/rule; returns the hits to fail on. */
function ratchet(file, rule, hits) {
  const cap = KNOWN_DRIFT.get(file)?.[rule] ?? 0;
  if (hits.length > cap) return hits.slice(cap).map((h) => `${file}:${h.line}: ${h.why}`);
  if (hits.length < cap) {
    notes.push(`${file}: KNOWN_DRIFT ${rule} cap ${cap} > ${hits.length} hits - lower it`);
  }
  return [];
}

let srcFiles = 0;
let docFiles = 0;

for (const file of walk(
  join(REPO_ROOT, "packages"),
  (r) => /^packages\/[^/]+\/src\/.*\.ts$/.test(r) && !/\.test\.ts$/.test(r),
)) {
  const r = rel(file);
  if (HISTORY.test(`/${r}`)) continue;
  srcFiles++;
  const text = readText(file);
  problems.push(...ratchet(r, "v", scanVersionLiterals(text)));
  problems.push(...ratchet(r, "pin", scanNpmPins(stripComments(text))));
}

for (const file of [
  ...walk(join(REPO_ROOT, "docs"), (r) => /\.mdx?$/.test(r)),
  ...walk(join(REPO_ROOT, "packages"), (r) => /^packages\/[^/]+\/README\.md$/.test(r)),
]) {
  const r = rel(file);
  if (HISTORY.test(`/${r}`)) continue;
  docFiles++;
  problems.push(...ratchet(r, "pin", scanNpmPins(readText(file))));
}

const known = [...KNOWN_DRIFT.entries()].map(([f, c]) => `${f} (${Object.keys(c).join("+")})`);
report(NAME, problems, {
  notes: [
    `${srcFiles} source + ${docFiles} doc files scanned; self-test ${selfTestFailed.length === 0 ? "passed" : "FAILED"}`,
    `KNOWN_DRIFT ratchet: ${known.length} files (${known.join(", ")})`,
    ...notes,
  ],
  stats: { srcFiles, docFiles },
});
