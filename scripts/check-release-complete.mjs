#!/usr/bin/env node
/**
 * check-release-complete — every publishable package whose current version has a
 * `v<version>` git tag must exist at that version on the npm registry.
 *
 * Why: release.yml publishes per package via trusted publishing, so a tag can be
 * PARTIALLY released (v2.1.0 shipped 2 of 9 packages — the 7 others were 404 and
 * `@codai/axiom-axm-lsp@2.1.0` was uninstallable for a day). Repair with
 * `scripts/release-bootstrap.ps1 -Publish -Missing`.
 *
 * Versions without a tag are in-progress bumps and are reported, not failed.
 * Network is required: unreachable registry → skipped (note) locally, FAIL under
 * `--strict` (CI has network; a silent skip there would defeat the guard).
 *
 * S-1322: under `--strict` (release.yml runs it right after `changeset publish`) it also asserts
 * that every non-npm surface naming the release carries the @codai/axiom-mcp version —
 * CITATION.cff, packages/mcp/server.json (both fields), crates/axiom-hook/Cargo.toml,
 * packages/vscode-axm/package.json — and that SECURITY.md lists the `<major>.x` line. Outside
 * `--strict` a mismatch is a note (a version bump is legitimately in progress).
 * `node scripts/sync-release-versions.mjs` fixes all of them.
 *
 * Usage: node scripts/check-release-complete.mjs [--strict] [--json] [--help]
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { args, REPO_ROOT, readJson, report, STRICT, workspacePackages } from "./_guard-lib.mjs";

if (args.has("--help") || args.has("-h")) {
  console.log(
    "usage: node scripts/check-release-complete.mjs [--strict] [--json]\n" +
      "       node scripts/check-release-complete.mjs --tag v4.0.0        # strict SemVer check\n" +
      "       node scripts/check-release-complete.mjs --node-security     # pinned Node is newest\n" +
      "       node scripts/check-release-complete.mjs --strict --attempts 40 --interval 30\n" +
      "  every tagged packages/* version must be on the npm registry;\n" +
      "  --strict: unreachable registry fails, and CITATION.cff / server.json / Cargo.toml /\n" +
      "  vscode-axm / SECURITY.md must name the @codai/axiom-mcp version (fix: sync-release-versions.mjs);\n" +
      "  --attempts/--interval: poll the registry longer before reporting (S-1429)",
  );
  process.exit(0);
}

// S-1429: strict SemVer v-tag. release.yml's preflight refuses anything that is not
// v<major>.<minor>.<patch> (optional -prerelease / +build), so a typo like `v4.0` or
// `v4.0.0foo` never reaches a publish. Exposed as `--tag <t>` so the workflow reuses the
// exact same rule here instead of a second, drifting regex. Also validates every tag the
// completion pass reads.
const SEMVER_TAG_RE =
  /^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z][0-9A-Za-z.-]*)?(\+[0-9A-Za-z][0-9A-Za-z.-]*)?$/;

const tagArgIdx = process.argv.indexOf("--tag");
if (tagArgIdx >= 0) {
  const tag = process.argv[tagArgIdx + 1];
  if (tag && SEMVER_TAG_RE.test(tag)) {
    console.log(`ok    ${tag} is a strict SemVer v-tag`);
    process.exit(0);
  }
  console.error(
    `release-complete: "${tag ?? ""}" is not a strict SemVer v<major>.<minor>.<patch> tag`,
  );
  process.exit(1);
}

if (args.has("--node-security")) await nodeSecurityGuard();

const REGISTRY = process.env.NPM_CONFIG_REGISTRY ?? "https://registry.npmjs.org";
const TIMEOUT_MS = 8_000;

/** Compare two x.y.z strings numerically. */
function cmpSemver(a, b) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
}

/**
 * S-1429: the scheduled Node-security guard. release.yml pins each Node line EXACTLY
 * (`AXIOM_NODE_VERSION` / `AXIOM_NODE_SEA_VERSION`); this FAILS when a pinned patch is no
 * longer the newest release of its major.minor line — i.e. a patch/security release the pin
 * missed. Network required: unreachable nodejs.org is a note locally, FAIL under `--strict`.
 * Wire it into a `schedule:` workflow (the release workflow itself must not run on a cron).
 */
async function nodeSecurityGuard() {
  const yml = readFileSync(join(REPO_ROOT, ".github/workflows/release.yml"), "utf8");
  const pins = [...yml.matchAll(/AXIOM_NODE(?:_SEA)?_VERSION:\s*"([^"]+)"/g)].map((m) => m[1]);
  if (pins.length === 0) {
    report("node-security", [
      "no AXIOM_NODE_VERSION / AXIOM_NODE_SEA_VERSION pin in .github/workflows/release.yml",
    ]);
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10_000);
  let index;
  try {
    const res = await fetch("https://nodejs.org/dist/index.json", { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    index = await res.json();
  } catch (err) {
    const msg = `nodejs.org/dist/index.json unreachable: ${err instanceof Error ? err.message : String(err)}`;
    if (STRICT) report("node-security", [msg]);
    report("node-security", [], { notes: [`skipped: ${msg}`], skipped: true });
  } finally {
    clearTimeout(timer);
  }
  const problems = [];
  const notes = [];
  for (const pin of pins) {
    if (!/^\d+\.\d+\.\d+$/.test(pin)) {
      problems.push(`pin "${pin}" is not an exact x.y.z — a security patch can slip in silently`);
      continue;
    }
    const line = pin.split(".").slice(0, 2).join(".");
    const newest = index
      .map((r) => String(r.version).replace(/^v/, ""))
      .filter((v) => v.startsWith(`${line}.`))
      .sort(cmpSemver)
      .at(-1);
    if (!newest) {
      notes.push(`no nodejs.org release for the ${line} line yet`);
      continue;
    }
    if (newest !== pin) {
      problems.push(
        `Node ${pin} is behind ${newest} on the ${line} line — bump AXIOM_NODE*_VERSION (security/patch release)`,
      );
    } else {
      notes.push(`Node ${pin} is the newest ${line} release`);
    }
  }
  report("node-security", problems, { notes });
}

const tags = spawnSync("git", ["tag", "-l", "v*"], { cwd: REPO_ROOT, encoding: "utf8" });
const tagSet = new Set(tags.status === 0 ? tags.stdout.split(/\r?\n/).filter(Boolean) : []);

const packages = workspacePackages()
  .map((dir) => readJson(join(REPO_ROOT, "packages", dir, "package.json")))
  .filter((pkg) => !pkg.private && typeof pkg.name === "string");

// S-1429: longer registry poll in one call. Reproduce release.yml's wait loop here so the same
// guard can run standalone: resolve the packuments up to `--attempts` times, `--interval`
// seconds apart (default 30), until every TAGGED version is visible. release.yml runs
// `--strict --attempts 40 --interval 30` (~20 min) - enough for the largest tarball.
const attemptsIdx = process.argv.indexOf("--attempts");
if (attemptsIdx >= 0) {
  const attempts = Number(process.argv[attemptsIdx + 1]) || 1;
  const intervalIdx = process.argv.indexOf("--interval");
  const interval = intervalIdx >= 0 ? Number(process.argv[intervalIdx + 1]) || 30 : 30;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const probe = await Promise.all(packages.map((pkg) => registryVersions(pkg.name)));
    const missing = packages.filter(
      (pkg, i) => tagSet.has(`v${pkg.version}`) && probe[i] !== null && !probe[i].has(pkg.version),
    );
    if (missing.length === 0 || attempt === attempts) break;
    console.log(
      `release-complete: ${missing.length} tagged package(s) not on the registry yet; attempt ${attempt}/${attempts}, waiting ${interval}s`,
    );
    await new Promise((r) => setTimeout(r, interval * 1000));
  }
}

async function registryVersions(name) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${REGISTRY}/${encodeURIComponent(name).replace(/%40/g, "@")}`, {
      signal: ctrl.signal,
      headers: { accept: "application/vnd.npm.install-v1+json" },
    });
    // null = the package was never published (a new package, e.g. the @codai/axiom-hook-*
    // platform packages of S-1318 whose first version is the next release).
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    return new Set(Object.keys(body.versions ?? {}));
  } finally {
    clearTimeout(timer);
  }
}

const problems = [];
const notes = [];
let released = 0;
let unreleased = 0;

/** Release-surface versions that must equal the mcp version (S-1322). */
function surfaceMismatches() {
  const mcp = readJson(join(REPO_ROOT, "packages/mcp/package.json")).version;
  const text = (rel) => readFileSync(join(REPO_ROOT, rel), "utf8");
  const out = [];
  const expect = (what, got) => {
    if (got !== mcp) out.push(`${what} is ${got ?? "(missing)"}, expected ${mcp}`);
  };
  expect("CITATION.cff version", text("CITATION.cff").match(/^version:\s*"?([^"\s]+)"?/m)?.[1]);
  const server = readJson(join(REPO_ROOT, "packages/mcp/server.json"));
  expect("packages/mcp/server.json version", server.version);
  for (const [i, p] of (server.packages ?? []).entries()) {
    expect(`packages/mcp/server.json packages[${i}].version`, p.version);
  }
  expect(
    "crates/axiom-hook/Cargo.toml version",
    text("crates/axiom-hook/Cargo.toml").match(/^version\s*=\s*"([^"]+)"/m)?.[1],
  );
  expect(
    "packages/vscode-axm/package.json version",
    readJson(join(REPO_ROOT, "packages/vscode-axm/package.json")).version,
  );
  const major = mcp.split(".")[0];
  if (!new RegExp(`\\b${major}\\.x\\b`).test(text("SECURITY.md"))) {
    out.push(`SECURITY.md does not list the ${major}.x line under Supported versions`);
  }
  return out;
}

for (const m of surfaceMismatches()) {
  if (STRICT) problems.push(`${m} — run node scripts/sync-release-versions.mjs`);
  else notes.push(`version drift (fails under --strict): ${m}`);
}

let results;
try {
  results = await Promise.all(packages.map((pkg) => registryVersions(pkg.name)));
} catch (err) {
  const msg = `registry ${REGISTRY} unreachable: ${err instanceof Error ? err.message : String(err)}`;
  if (STRICT) report("release-complete", [msg]);
  report("release-complete", [], { notes: [`skipped: ${msg}`], skipped: true });
}

packages.forEach((pkg, i) => {
  const tag = `v${pkg.version}`;
  if (!tagSet.has(tag)) {
    unreleased++;
    return;
  }
  if (results[i] === null) {
    const msg = `${pkg.name} has never been published (new package; first publish is the next release — enable npm trusted publishing for it first: scripts/npm-trust-all.ps1)`;
    if (STRICT) problems.push(msg);
    else notes.push(msg);
    return;
  }
  released++;
  if (!results[i].has(pkg.version)) {
    problems.push(
      `${pkg.name}@${pkg.version} is tagged ${tag} but absent from the registry — run scripts/release-bootstrap.ps1 -Publish -Missing`,
    );
  }
});

notes.push(`${released} tagged package version(s) present on ${REGISTRY}`);
if (unreleased > 0) notes.push(`${unreleased} version(s) not yet tagged (in progress)`);
report("release-complete", problems, { notes });
