#!/usr/bin/env node
/**
 * check-notices - the SPDX allow-list gate for third-party code that is BUNDLED into the
 * distributed files. `docs/legal/license-policy.md` is the policy source of truth; this guard
 * checks every checked-in `THIRD_PARTY_NOTICES.md` against it and against the package's own
 * bundle graph:
 *
 *  1. allow-list  - every licence expression in a notices file evaluates to an allowed SPDX id
 *                   (OR = any operand, AND = every operand, WITH = the base id). A token that is
 *                   not in the allow/review/forbidden buckets at all is UNKNOWN and fails closed.
 *  2. bundle graph - the package set named in `THIRD_PARTY_NOTICES.md` equals the set reached by
 *                   resolving the package's runtime dependencies under its `tsdown.config.ts`
 *                   `alwaysBundle` / `neverBundle` rules - i.e. exactly what is inlined into the
 *                   shipped files. Skipped with a note when `node_modules` is not installed.
 *  3. every bundler ships notices - a package whose bundle rules would inline a third-party
 *                   package but that has no `THIRD_PARTY_NOTICES.md` fails (a forgetting bug).
 *  4. native bins  - every `@codai/axiom-hook-<os>-<cpu>` package declares an allowed licence and
 *                   the Rust std attribution note exists (`docs/legal/rust-std-attribution.md`).
 *  5. redaction    - no home / checkout path leaks into the tracked legal + root docs.
 *
 * Non-vacuous: `selfTest()` runs on EVERY invocation and fails the guard when the SPDX evaluator
 * or the notices parser stops rejecting a planted `GPL-3.0`, so an emptied allow-list cannot pass.
 *
 * Usage: node scripts/check-notices.mjs [--root <dir>] [--json] [--strict]
 */
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPTS_DIR, "..");

const argv = process.argv.slice(2);
const argValue = (n) => {
  const i = argv.indexOf(n);
  return i >= 0 ? argv[i + 1] : undefined;
};
const JSON_MODE = argv.includes("--json");
const ROOT = resolve(argValue("--root") ?? REPO_ROOT);

const NAME = "notices";
const NOTICES = "THIRD_PARTY_NOTICES.md";
const POLICY_DOC = "docs/legal/license-policy.md";
const RUST_NOTE = "docs/legal/rust-std-attribution.md";
const FIRST_PARTY = /^@codai\/axiom(-|$)/;
const HOOK_PKG = /^@codai\/axiom-hook-/;

/**
 * The buckets, mirrored from `docs/legal/license-policy.md`. The guard cross-checks the doc, so a
 * policy edit that widens the allow-list without editing the guard (or the reverse) fails.
 */
const ALLOWED = ["MIT", "ISC", "BSD-2-Clause", "BSD-3-Clause", "Apache-2.0", "0BSD", "CC0-1.0"];
const REVIEW = ["MPL-2.0", "LGPL-2.1", "LGPL-3.0", "EPL-2.0", "CDDL-1.0"];
const FORBIDDEN = ["GPL-2.0", "GPL-3.0", "AGPL-3.0", "SSPL", "BUSL-1.1"];
const ALLOWED_SET = new Set(ALLOWED);
const KNOWN = new Set([...ALLOWED, ...REVIEW, ...FORBIDDEN]);

const relRoot = (p) => relative(ROOT, p).split("\\").join("/");

// ---------------------------------------------------------------------------------------------
// SPDX-lite: OR / AND / WITH / parentheses, evaluated with NO short-circuit so a bad operand in
// the unreached half of an OR is still seen. Unknown tokens are recorded and fail closed.
// ---------------------------------------------------------------------------------------------
export function spdxVerdict(expr) {
  const tokens = expr
    .replace(/([()])/g, " $1 ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const unknown = [];
  let i = 0;
  const peek = () => tokens[i];
  const eat = () => tokens[i++];
  const idAllowed = (id) => {
    if (id === "OR" || id === "AND" || id === "WITH") return false;
    if (!KNOWN.has(id)) unknown.push(id);
    return ALLOWED_SET.has(id);
  };
  const primary = () => {
    if (peek() === "(") {
      eat();
      const v = or();
      if (peek() === ")") eat();
      return v;
    }
    return idAllowed(eat() ?? "");
  };
  const withClause = () => {
    const base = primary();
    if (peek() === "WITH") {
      eat();
      const exc = eat() ?? "";
      // An exception (e.g. `Classpath-exception-2.0`) does not loosen the base licence.
      return base && (exc === "" || (base && !/^GPL/.test(exc)));
    }
    return base;
  };
  const and = () => {
    const parts = [withClause()];
    while (peek() === "AND") {
      eat();
      parts.push(withClause());
    }
    return parts.every(Boolean);
  };
  const or = () => {
    const parts = [and()];
    while (peek() === "OR") {
      eat();
      parts.push(and());
    }
    return parts.some(Boolean);
  };
  const ok = or();
  return { ok, unknown };
}

/** Every licence problem in a set of `{name, license}` rows, allow-list only. */
export function checkLicences(rows) {
  const problems = [];
  for (const r of rows) {
    const { ok, unknown } = spdxVerdict(r.license);
    for (const id of unknown) {
      problems.push(
        `${r.name}@${r.version}: unknown licence id "${id}" (not in any policy bucket)`,
      );
    }
    if (!ok) {
      problems.push(
        `${r.name}@${r.version}: licence "${r.license}" is outside the allow-list (${ALLOWED.join(", ")})`,
      );
    }
  }
  return problems;
}

/** Data rows of the notices table (`| Package | Version | License | Repository |`). */
export function parseNotices(text) {
  const rows = [];
  for (const line of text.split("\n")) {
    const m = line.match(/^\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*([^|]*?)\s*\|\s*$/);
    if (!m) continue;
    const name = m[1].trim();
    if (name === "Package" || /^-+$/.test(name) || name === "") continue;
    rows.push({ name, version: m[2].trim(), license: m[3].trim() });
  }
  return rows;
}

// ---------------------------------------------------------------------------------------------
// Bundle graph, from the package's tsdown rules + Node resolution on real paths.
// ---------------------------------------------------------------------------------------------
function readBundleRules(pkgDir) {
  const config = join(pkgDir, "tsdown.config.ts");
  let src;
  try {
    src = readFileSync(config, "utf8");
  } catch {
    return { always: [], never: [] };
  }
  const literals = (name) => {
    const key = src.indexOf(`${name}:`);
    if (key < 0) return [];
    const open = src.indexOf("[", key);
    if (open < 0) return [];
    let depth = 0;
    let end = open;
    for (let i = open; i < src.length; i++) {
      if (src[i] === "[") depth++;
      else if (src[i] === "]") {
        depth--;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    const out = [];
    for (const m of src.slice(open, end).matchAll(/\/((?:\\.|[^/\\\n])+)\/([a-z]*)/g)) {
      try {
        out.push(new RegExp(m[1], m[2]));
      } catch {
        /* not a regex literal */
      }
    }
    return out;
  };
  return { always: literals("alwaysBundle"), never: literals("neverBundle") };
}

function resolveDep(fromDir, name) {
  let dir = fromDir;
  for (;;) {
    const candidate = join(dir, "node_modules", name, "package.json");
    try {
      readFileSync(candidate, "utf8");
      // pnpm links `<pkg>/node_modules/<dep>` to `.pnpm/<dep>@<v>/node_modules/<dep>`; resolving
      // the real path is what makes the dep's OWN siblings (its transitive deps) reachable.
      return realpathSync(dirname(candidate));
    } catch {
      const parent = dirname(dir);
      if (parent === dir) return undefined;
      dir = parent;
    }
  }
}

/** The third-party `name@version` set the package's bundle graph would inline, or undefined. */
function bundleGraph(pkgDir) {
  const rules = readBundleRules(pkgDir);
  const never = rules.never;
  const always = rules.always;
  const bundled = (name) =>
    FIRST_PARTY.test(name)
      ? true
      : never.some((r) => r.test(name))
        ? false
        : always.some((r) => r.test(name));
  let rootPkg;
  try {
    rootPkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
  } catch {
    return undefined;
  }
  const anyResolved = [...Object.keys(rootPkg.dependencies ?? {})].some((n) =>
    resolveDep(pkgDir, n),
  );
  if (!anyResolved) return undefined; // node_modules not installed
  const found = new Map();
  const seen = new Set();
  const visit = (dir, pkg) => {
    if (seen.has(dir)) return;
    seen.add(dir);
    if (!FIRST_PARTY.test(pkg.name ?? "")) {
      found.set(`${pkg.name}@${pkg.version}`, {
        name: pkg.name ?? "",
        version: pkg.version ?? "",
        license: pkg.license ?? "",
      });
    }
    const peers = pkg.peerDependenciesMeta ?? {};
    const names = [
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.peerDependencies ?? {}).filter((n) => !peers[n]?.optional),
    ];
    for (const n of names) {
      if (!bundled(n)) continue;
      const target = resolveDep(dir, n);
      if (!target) continue;
      visit(target, JSON.parse(readFileSync(join(target, "package.json"), "utf8")));
    }
  };
  visit(pkgDir, rootPkg);
  return found;
}

/** A static "this package has bundle rules" signal that needs no `node_modules`. */
function hasAlwaysBundle(pkgDir) {
  return readBundleRules(pkgDir).always.length > 0;
}

/** `packages/*` directories that exist (skip `_v1` and node_modules). */
function packageDirs() {
  const dir = join(ROOT, "packages");
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isDirectory() && !e.name.startsWith("_") && e.name !== "node_modules")
    .map((e) => join(dir, e.name))
    .sort();
}

const exists = (p) => {
  try {
    readFileSync(p);
    return true;
  } catch {
    return false;
  }
};

// ---------------------------------------------------------------------------------------------
function selfTest() {
  const problems = [];
  const t = (id, expected) => {
    const { ok } = spdxVerdict(id);
    if (ok !== expected)
      problems.push(`self-test: spdxVerdict(${JSON.stringify(id)}) => ${ok}, want ${expected}`);
  };
  t("MIT", true);
  t("Apache-2.0", true);
  t("MIT OR GPL-3.0", true);
  t("MIT AND GPL-3.0", false);
  t("GPL-3.0", false);
  t("AGPL-3.0", false);
  t("Foobar-1.0", false);
  const rows = parseNotices(
    `| Package | Version | License | Repository |\n| --- | --- | --- | --- |\n| zod | 4.6.7 | MIT | x |\n`,
  );
  if (rows.length !== 1) problems.push(`self-test: parseNotices read ${rows.length} rows, want 1`);
  if (checkLicences([{ name: "evil", version: "9.9.9", license: "GPL-3.0" }]).length === 0) {
    problems.push("self-test: a planted GPL-3.0 row was NOT rejected");
  }
  return problems;
}

/** The licence buckets stated by the policy doc, or undefined when it cannot be read. */
function policyBuckets() {
  let text;
  try {
    text = readFileSync(join(ROOT, POLICY_DOC), "utf8");
  } catch {
    return undefined;
  }
  const buckets = {};
  for (const line of text.split("\n")) {
    const m = line.match(/^\|\s*\*\*(Allowed|Review|Forbidden)\*\*\s*\|\s*([^|]+?)\s*\|/);
    if (m) {
      buckets[m[1]] = m[2]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }
  return buckets;
}

const LOCAL_PATH = /[a-z]:[\\/](users|gh)[\\/]/i;
function redactionProblems() {
  const problems = [];
  const files = [
    join(ROOT, "CONTRIBUTING.md"),
    join(ROOT, "SECURITY.md"),
    join(ROOT, "SUPPORT.md"),
  ];
  const legalDir = join(ROOT, "docs", "legal");
  try {
    for (const e of readdirSync(legalDir, { withFileTypes: true })) {
      if (e.isFile() && e.name.endsWith(".md")) files.push(join(legalDir, e.name));
    }
  } catch {
    /* no docs/legal */
  }
  for (const f of files) {
    let text;
    try {
      text = readFileSync(f, "utf8");
    } catch {
      continue;
    }
    if (LOCAL_PATH.test(text)) problems.push(`${relRoot(f)}: contains a local absolute path`);
  }
  return problems;
}

function main() {
  const problems = [];
  const notes = [];

  for (const p of selfTest()) problems.push(p);

  const buckets = policyBuckets();
  if (buckets === undefined) {
    problems.push(`${POLICY_DOC} is missing: the allow-list has no source of truth`);
  } else {
    const docAllowed = (buckets.Allowed ?? []).sort();
    const guardAllowed = [...ALLOWED].sort();
    if (docAllowed.join("|") !== guardAllowed.join("|")) {
      problems.push(
        `${POLICY_DOC} Allowed bucket (${docAllowed.join(", ")}) disagrees with the guard (${guardAllowed.join(", ")})`,
      );
    }
    if (!(buckets.Forbidden ?? []).includes("GPL-3.0")) {
      problems.push(`${POLICY_DOC} Forbidden bucket does not list GPL-3.0`);
    }
  }

  const dirs = packageDirs();
  let noticesChecked = 0;
  let graphsResolved = 0;
  let bundlers = 0;
  for (const pkgDir of dirs) {
    let pkg;
    try {
      pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
    } catch {
      continue;
    }
    const graph = bundleGraph(pkgDir);
    const isBundler = (graph !== undefined && graph.size > 0) || hasAlwaysBundle(pkgDir);
    const private_ = pkg.private === true;
    const noticesPath = join(pkgDir, NOTICES);
    const declaresNotices =
      Array.isArray(pkg.files) && pkg.files.some((f) => /THIRD_PARTY_NOTICES/.test(f));
    const prepackOk =
      typeof pkg.scripts?.prepack === "string" &&
      pkg.scripts.prepack.includes("gen-third-party-notices");

    if (isBundler && !private_) {
      bundlers++;
      // "Ships notices" is declared statically: the file must be in the tarball `files` list and
      // regenerated by `prepack`, so the published artifact always carries current notices - a
      // check that needs no build and no `node_modules`.
      if (!declaresNotices) {
        problems.push(
          `${relRoot(pkgDir)} (${pkg.name}) bundles third-party code but does not list ${NOTICES} in "files"`,
        );
      }
      if (!prepackOk) {
        problems.push(
          `${relRoot(pkgDir)} (${pkg.name}) bundles third-party code but has no prepack running gen-third-party-notices`,
        );
      }
    } else if (isBundler) {
      notes.push(
        `note: ${relRoot(pkgDir)} bundles third-party code but is private (not published)`,
      );
    }

    // The allow-list applies to every bundled dependency's OWN licence, independent of whether a
    // generated notices file is present (the file is git-ignored; CI may not have run prepack).
    if (graph !== undefined) {
      graphsResolved++;
      for (const dep of graph.values()) {
        const { ok, unknown } = spdxVerdict(dep.license);
        if (unknown.length === 0 && ok) continue;
        const why =
          unknown.length > 0
            ? `unknown licence id "${unknown[0]}"`
            : `licence "${dep.license}" is outside the allow-list`;
        const msg = `${relRoot(pkgDir)}: ${dep.name}@${dep.version}: ${why}`;
        // The allow-list binds the packages we PUBLISH; a private build artifact (.vsix) is
        // reported so the gap is visible, but it is not a release blocker.
        if (private_) notes.push(`note: ${msg} (private, not published)`);
        else problems.push(msg);
      }
    }

    if (!exists(noticesPath)) continue;
    noticesChecked++;
    const rows = parseNotices(readFileSync(noticesPath, "utf8"));
    for (const p of checkLicences(rows)) problems.push(`${relRoot(noticesPath)}: ${p}`);
    if (rows.length === 0) {
      // An empty notices file is fine only when the bundle graph is genuinely empty.
      if (graph !== undefined && graph.size > 0) {
        problems.push(
          `${relRoot(noticesPath)}: no third-party packages listed but the bundle graph has ${graph.size}`,
        );
      }
      continue;
    }
    if (graph === undefined) continue;
    const listed = new Set(rows.map((r) => `${r.name}@${r.version}`));
    const missing = [...graph.keys()].filter((x) => !listed.has(x)).sort();
    const extra = [...listed].filter((x) => !graph.has(x)).sort();
    if (missing.length > 0) {
      problems.push(`${relRoot(noticesPath)}: missing from notices: ${missing.join(", ")}`);
    }
    if (extra.length > 0) {
      problems.push(`${relRoot(noticesPath)}: not in the bundle graph: ${extra.join(", ")}`);
    }
  }

  // Native binaries: an allowed licence on each platform package, plus the Rust std note.
  for (const pkgDir of dirs) {
    let pkg;
    try {
      pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
    } catch {
      continue;
    }
    if (!HOOK_PKG.test(pkg.name ?? "")) continue;
    const { ok, unknown } = spdxVerdict(pkg.license ?? "");
    if (unknown.length > 0 || !ok) {
      problems.push(`${pkg.name}: licence "${pkg.license ?? "(none)"}" is not allowed`);
    }
  }
  if (!exists(join(ROOT, RUST_NOTE))) {
    problems.push(
      `${RUST_NOTE} is missing (the native hook binaries ship the Rust standard library)`,
    );
  }

  for (const p of redactionProblems()) problems.push(p);

  notes.push(
    `${bundlers} published bundler(s), ${noticesChecked} notices file(s) present, ${graphsResolved} bundle graph(s) resolved`,
  );
  if (graphsResolved === 0) {
    notes.push(
      "bundle graph not resolved (node_modules not installed): only the static checks ran",
    );
  }

  report(NAME, problems, { notes, stats: { bundlers, noticesChecked, graphsResolved } });
}

/** House-format print + exit, independent of `_guard-lib` so the fixture A/B is self-contained. */
function report(name, problems, { notes = [], stats = {} } = {}) {
  const ok = problems.length === 0;
  if (JSON_MODE) {
    process.stdout.write(`${JSON.stringify({ guard: name, ok, problems, notes, ...stats })}\n`);
  } else if (ok) {
    console.log(`OK    ${name}${notes.length > 0 ? `: ${notes.join("; ")}` : ""}`);
  } else {
    for (const p of problems) console.log(`FAIL  ${name}: ${p}`);
  }
  process.exit(ok ? 0 : 1);
}

main();
