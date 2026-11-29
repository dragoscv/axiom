#!/usr/bin/env node
/**
 * doc-test — run the documented "first five minutes" against the PACKED tarball (S-1426).
 *
 * The README quickstart and `docs/getting-started/gate-first-quickstart.md` promise a set of
 * commands a new user types in order. Documentation that is not executed drifts. This script:
 *
 *   1. installs the packed `@codai/axiom-mcp` tarball into a throwaway prefix (not the global
 *      bin, and never the checked-out source), so the commands run against exactly the bytes
 *      `npm publish` would ship;
 *   2. creates a throwaway repository root and a throwaway HOME, so nothing touches the real
 *      `~/.axiom` or the working tree;
 *   3. runs each documented command, asserting exit code, output shape and side effects;
 *   4. asserts every documented command string STILL APPEARS in the doc that promises it, so a
 *      doc edit that no longer matches the test fails the test (drift in both directions).
 *
 * Usage:
 *   node scripts/doc-test.mjs --tarball packages/mcp/codai-axiom-mcp-<version>.tgz [--keep]
 *
 * Exit code is the number of failed steps. The last lines are the SUMMARY block.
 *
 * The tarball is built by the caller (`pnpm --filter @codai/axiom-mcp pack`, through the
 * run-build wrapper) — this script never builds and never installs into the checkout.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** The node that runs this script also runs the packed CLI (a `.js` file is not spawnable on Windows). */
const NODE = process.execPath;

const argv = process.argv.slice(2);
const keep = argv.includes("--keep");
const tarballArg = argv[argv.indexOf("--tarball") + 1];
if (argv.indexOf("--tarball") === -1 || !tarballArg || tarballArg.startsWith("--")) {
  console.error(
    "doc-test: --tarball <path.tgz> is required (build it first: pnpm --filter @codai/axiom-mcp pack)",
  );
  process.exit(2);
}
const TARBALL = resolve(REPO_ROOT, tarballArg);
if (!existsSync(TARBALL)) {
  console.error(`doc-test: tarball not found: ${TARBALL}`);
  process.exit(2);
}

// ------------------------------------------------------------------------ scratch locations --

const scratch = mkdtempSync(join(tmpdir(), "axiom-doc-test-"));
const prefix = join(scratch, "prefix"); // npm --prefix: the throwaway install root
const home = join(scratch, "home"); // a throwaway HOME / USERPROFILE
const root = join(scratch, "repo"); // a throwaway repository the commands act on
for (const d of [prefix, home, root]) mkdirSync(d, { recursive: true });

/** Env for every child: throwaway HOME/USERPROFILE, no colour, no update checks. */
const childEnv = {
  ...process.env,
  HOME: home,
  USERPROFILE: home,
  XDG_CONFIG_HOME: join(home, ".config"),
  XDG_CACHE_HOME: join(home, ".cache"),
  NO_COLOR: "1",
  FORCE_COLOR: "0",
  CI: "true",
};
delete childEnv.AXIOM_ORG_POLICY;

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    cwd: opts.cwd ?? root,
    env: childEnv,
    input: opts.input,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  if (res.error) return { code: 127, stdout: "", stderr: String(res.error.message) };
  return { code: res.status ?? 1, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
}

// ------------------------------------------------------------------------ the documented flow --

/** `doc` = the file that promises the command; `text` = the exact command line it shows. */
const STEPS = [
  {
    id: "version",
    doc: "docs/getting-started/gate-first-quickstart.md",
    text: "axiom --version",
    args: ["--version"],
    check: (r) =>
      /\d+\.\d+\.\d+/.test(r.stdout) ? null : `no semantic version in output: ${r.stdout.trim()}`,
  },
  {
    id: "setup init",
    doc: "docs/getting-started/gate-first-quickstart.md",
    text: "axiom setup init",
    args: ["setup", "init"],
    // The documented outcome is "the repo is wired": a policy lands under .axiom/ and the very
    // next step (setup doctor) proves it loads. The exact policy filename is asserted by the
    // init writer's own tests; this step stays agnostic so it tracks the user-visible flow.
    check: () =>
      existsSync(join(root, ".axiom", "axiom.json")) ||
      existsSync(join(root, ".axiom", "gate-profile.json"))
        ? null
        : "setup init wrote no policy under .axiom/",
  },
  {
    id: "setup doctor",
    doc: "docs/getting-started/gate-first-quickstart.md",
    text: "axiom setup doctor",
    args: ["setup", "doctor"],
    expectCode: 0,
  },
  {
    id: "hook gate --stdin",
    doc: "docs/getting-started/gate-first-quickstart.md",
    text: "axiom hook gate --stdin --format auto",
    args: ["hook", "gate", "--stdin", "--format", "auto"],
    input: `${JSON.stringify({
      hook_event_name: "PreToolUse",
      cwd: root,
      tool_name: "Write",
      tool_input: { file_path: ".env", content: "SECRET=1\n" },
    })}\n`,
    check: (r) =>
      /deny/i.test(r.stdout) ? null : `no deny document on stdout: ${r.stdout.trim()}`,
  },
  {
    id: "explain",
    doc: "docs/getting-started/gate-first-quickstart.md",
    text: "axiom explain last",
    args: ["explain", "last"],
  },
  {
    id: "plan compile",
    doc: "docs/getting-started/gate-first-quickstart.md",
    text: "axiom plan compile plan.json --root . -o bundle.json",
    run: () => {
      writeFileSync(
        join(root, "plan.json"),
        `${JSON.stringify(
          {
            apiVersion: "axiom.dev/v2",
            kind: "Plan",
            name: "hello",
            intent: "Add a greeting module.",
            artifacts: [
              {
                path: "greeting.txt",
                op: "create",
                source: { type: "inline", content: "hello\n" },
              },
            ],
          },
          null,
          2,
        )}\n`,
      );
      return run(NODE, [BIN, "plan", "compile", "plan.json", "--root", ".", "-o", "bundle.json"]);
    },
    check: () =>
      existsSync(join(root, "bundle.json")) ? null : "plan compile did not write bundle.json",
  },
  {
    id: "plan check",
    doc: "docs/getting-started/gate-first-quickstart.md",
    text: "axiom plan check bundle.json --root .",
    args: ["plan", "check", "bundle.json", "--root", "."],
    expectCode: 0,
  },
  {
    id: "plan apply --dry-run",
    doc: "docs/getting-started/gate-first-quickstart.md",
    text: "axiom plan apply bundle.json --root . --dry-run",
    args: ["plan", "apply", "bundle.json", "--root", ".", "--dry-run"],
    expectCode: 0,
  },
];

// ------------------------------------------------------------------------ install the tarball --

let BIN;
function extractTarball() {
  // `tar` ships with Windows 10+ and on every CI runner. Extracting avoids an npm resolution
  // step entirely and runs the exact bytes `npm publish` would ship (the package has no
  // runtime dependencies, so `package/` is self-contained).
  const res = run("tar", ["-xzf", TARBALL, "-C", prefix], { cwd: scratch });
  if (res.code !== 0) {
    console.error(`doc-test: extracting the tarball failed:\n${res.stderr || res.stdout}`);
    process.exit(2);
  }
  const pkgDir = join(prefix, "package");
  const cli = join(pkgDir, "dist", "cli.js");
  const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
  if (pkg.name !== "@codai/axiom-mcp" || !existsSync(cli)) {
    console.error(
      `doc-test: packed artifact is not @codai/axiom-mcp or dist/cli.js is missing (${cli})`,
    );
    process.exit(2);
  }
  console.log(`packed ${pkg.name}@${pkg.version} -> ${cli}`);
  return cli;
}

// ------------------------------------------------------------------------ run + report --

BIN = extractTarball();
execFileSync("git", ["init", "-q"], { cwd: root, env: childEnv });

const results = [];
function step(id, ok, detail) {
  results.push({ id, ok, detail });
  console.log(`${ok ? "OK  " : "FAIL"} ${id}${ok || !detail ? "" : `: ${detail}`}`);
}

for (const s of STEPS) {
  // Drift guard: the command the doc promises must still be there.
  const docPath = join(REPO_ROOT, s.doc);
  const doc = existsSync(docPath) ? readFileSync(docPath, "utf8") : "";
  if (!doc.includes(s.text)) {
    step(s.id, false, `${s.doc} no longer shows the command "${s.text}"`);
    continue;
  }
  const r = s.run ? s.run() : run(NODE, [BIN, ...s.args], { input: s.input });
  const expect = s.expectCode ?? 0;
  if (r.code !== expect) {
    step(
      s.id,
      false,
      `expected exit ${expect}, got ${r.code}${r.stderr.trim() ? `: ${r.stderr.trim().split("\n")[0]}` : ""}`,
    );
    continue;
  }
  const problem = s.check ? s.check(r) : null;
  step(s.id, problem === null || problem === undefined, problem);
}

// ------------------------------------------------------------------------ summary --

const failed = results.filter((r) => !r.ok);
console.log("");
console.log("doc-test SUMMARY");
console.log(`  tarball: ${TARBALL}`);
console.log(`  scratch: ${keep ? scratch : "(removed)"}`);
console.log(
  `  steps:   ${results.length} run, ${results.length - failed.length} ok, ${failed.length} failed`,
);
for (const f of failed) console.log(`  FAIL ${f.id}: ${f.detail}`);

if (!keep) rmSync(scratch, { recursive: true, force: true });
process.exit(failed.length);
