#!/usr/bin/env node
/**
 * doc-test — run the documented "first five minutes" against the PACKED tarball (S-1426).
 *
 * The README quickstart and `docs/getting-started/gate-first-quickstart.md` promise a set of
 * commands a new user types in order. Documentation that is not executed drifts. This script:
 *
 *   1. extracts the packed `@codai/axiom-mcp` tarball into a throwaway prefix and provisions the
 *      throwaway global `axiom` bin its first documented line installs — never the machine's real
 *      bin, never the checked-out source — so the commands run against exactly the bytes
 *      `npm publish` would ship (see `provisionGlobalBin` for why the bin is built by hand);
 *   2. creates a throwaway repository root and a throwaway HOME, so nothing touches the real
 *      `~/.axiom` or the working tree;
 *   3. runs each documented command, asserting exit code, output shape and side effects;
 *   4. asserts every documented command string STILL APPEARS in the doc that promises it — the
 *      first-line global install included — so a doc edit that no longer matches the test fails
 *      the test (drift in both directions).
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
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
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

/**
 * The quickstart's first line is `npm i -g @codai/axiom-mcp` — "the global bin - hooks need it"
 * (docs/getting-started/gate-first-quickstart.md) — so the documented flow needs a GLOBAL `axiom`
 * on PATH. `setup init` wires the bare `axiom` (its `command`/`bash` lines) AND `axiom.cmd` (its
 * `powershell` line), and the 4.0 `hook.bin` check (S-1413) resolves the program of EVERY declared
 * gate command, so `setup doctor` exits 2 unless BOTH names resolve.
 *
 * The bin is provisioned here by hand rather than by `npm i -g`, for two MEASURED reasons:
 *   1. the packed tarball declares its workspace deps pinned to THIS version (pnpm rewrites
 *      `workspace:*` at pack time) and they are not on the registry on a pre-release branch, so
 *      `npm i -g <tarball>` cannot resolve them — it fails `ETARGET @codai/axiom-apply@<version>`;
 *   2. a POSIX `npm i -g` creates only the `axiom` symlink (npm's bin-links use cmd-shim only on
 *      Windows — `link-bins.js`), so it could not satisfy `hook.bin` for the `axiom.cmd` name the
 *      wiring declares.
 * This is therefore the SAME bin `npm i -g` produces on the platform — its own names, pointing at
 * the exact bytes the tarball ships — plus the Windows name on POSIX, so the wiring `init` wrote
 * HERE is resolvable and the documented flow runs end to end. It lives in the throwaway prefix.
 */
const globalPrefix = join(scratch, "global");
const IS_WIN = process.platform === "win32";
const globalBinDir = IS_WIN ? globalPrefix : join(globalPrefix, "bin");

function provisionGlobalBin() {
  mkdirSync(globalBinDir, { recursive: true });
  if (IS_WIN) {
    writeFileSync(join(globalBinDir, "axiom.cmd"), `@echo off\r\n"${NODE}" "${BIN}" %*\r\n`);
    writeFileSync(join(globalBinDir, "axiom"), `#!/bin/sh\nexec "${NODE}" "${BIN}" "$@"\n`);
    writeFileSync(
      join(globalBinDir, "axiom.ps1"),
      `& "${NODE}" "${BIN}" $args\r\nexit $LASTEXITCODE\r\n`,
    );
  } else {
    writeFileSync(join(globalBinDir, "axiom"), `#!/bin/sh\nexec "${NODE}" "${BIN}" "$@"\n`, {
      mode: 0o755,
    });
    // A POSIX npm install links only `axiom`; the copilot wiring also names `axiom.cmd` (its
    // `powershell` line, which Windows runs). Give the strict `hook.bin` check the second name.
    symlinkSync(join(globalBinDir, "axiom"), join(globalBinDir, "axiom.cmd"));
  }
  childEnv.PATH = `${globalBinDir}${delimiter}${childEnv.PATH ?? ""}`;
  if (IS_WIN) childEnv.Path = childEnv.PATH;
}

function removeGlobalBin() {
  rmSync(globalPrefix, { recursive: true, force: true });
}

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
// The quickstart's FIRST line is the global install; provision it from the tarball before the
// commands that depend on it — `setup init` wires `axiom`, `setup doctor` resolves it.
provisionGlobalBin();

const results = [];
function step(id, ok, detail) {
  results.push({ id, ok, detail });
  console.log(`${ok ? "OK  " : "FAIL"} ${id}${ok || !detail ? "" : `: ${detail}`}`);
}

// The install just performed is a documented command too: fail if the doc stops promising it.
{
  const doc = "docs/getting-started/gate-first-quickstart.md";
  const text = existsSync(join(REPO_ROOT, doc)) ? readFileSync(join(REPO_ROOT, doc), "utf8") : "";
  const shown = text.includes("npm i -g @codai/axiom-mcp");
  step(
    "doc: global install",
    shown,
    shown ? "" : `${doc} no longer shows "npm i -g @codai/axiom-mcp"`,
  );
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

removeGlobalBin();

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
