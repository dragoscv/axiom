#!/usr/bin/env node
/**
 * Mutation smoke (D-38, replaces Stryker S-110 while @stryker-mutator/vitest-runner is not
 * Vitest-5 aware). A fixed catalog of 49 mutants on the security decisions of the write gate:
 * each mutant flips exactly one decision, the owning package's tests run, and the mutant must
 * be KILLED (tests fail). A survivor means that decision is untested — the run exits 1.
 *
 *   node scripts/mutation-smoke.mjs            # all mutants
 *   node scripts/mutation-smoke.mjs --list     # print the catalog
 *   node scripts/mutation-smoke.mjs --only=<id>[,<id>]
 *
 * Every mutated file is restored byte-for-byte in `finally` (and verified by sha256), so an
 * interrupted run leaves no mutant behind; a leftover `.mutation-smoke.bak` is restored first.
 * Packages are tested from source (vitest resolves workspace deps through each package's
 * vitest.config), so no build is needed between mutants. Uses execFile (no shell).
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** @type {{id:string,file:string,pkg:string,find:string,replace:string,why:string}[]} */
export const MUTANTS = [
  {
    id: "contain-escape",
    file: "packages/apply/src/contain.ts",
    pkg: "packages/apply",
    find: "if (!isContained(rootReal, parentReal)) {",
    replace: "if (false && !isContained(rootReal, parentReal)) {",
    why: "a path resolving outside the root must be refused (ERR_CONTAINMENT)",
  },
  {
    id: "contain-symlink",
    file: "packages/apply/src/contain.ts",
    pkg: "packages/apply",
    find: "if (st.isSymbolicLink()) {",
    replace: "if (false && st.isSymbolicLink()) {",
    why: "a symlink/junction segment must be refused (ERR_SYMLINK_IN_PATH)",
  },
  {
    id: "contain-create-exists",
    file: "packages/apply/src/contain.ts",
    pkg: "packages/apply",
    find: 'if (op === "create") {',
    replace: 'if (op === "create" && false) {',
    why: "op=create on an existing file must be refused (ERR_EXISTS)",
  },
  {
    id: "fsx-prefix-trap",
    file: "packages/apply/src/fsx.ts",
    pkg: "packages/apply",
    find: "return b === a || b.startsWith(a.endsWith(path.sep) ? a : a + path.sep);",
    replace: "return b === a || b.startsWith(a);",
    why: "/root-evil must not count as inside /root (separator-aware prefix)",
  },
  {
    id: "apply-toctou",
    file: "packages/apply/src/apply.ts",
    pkg: "packages/apply",
    find: "if (now !== f.preImage) {",
    replace: "if (false && now !== f.preImage) {",
    why: "a target changed between staging and commit must abort (ERR_PREIMAGE_CHANGED)",
  },
  {
    id: "apply-confirm-digest",
    file: "packages/apply/src/apply.ts",
    pkg: "packages/apply",
    find: 'if (mode !== "dry-run" && options.confirmDigest !== bundle.manifestDigest) {',
    replace:
      'if (false && mode !== "dry-run" && options.confirmDigest !== bundle.manifestDigest) {',
    why: "apply without the matching confirmDigest must be refused",
  },
  {
    id: "apply-digest-recompute",
    file: "packages/apply/src/apply.ts",
    pkg: "packages/apply",
    find: "if (recomputed !== bundle.manifestDigest) {",
    replace: "if (false && recomputed !== bundle.manifestDigest) {",
    why: "a bundle whose body does not hash to manifestDigest must be refused",
  },
  {
    id: "dsse-not-canonical",
    file: "packages/canon/src/dsse.ts",
    pkg: "packages/canon",
    find: 'if (canon !== text) return { ok: false, keyids: [], reason: "NOT_CANONICAL" };',
    replace: "",
    why: "a non-JCS payload must not verify (signature malleability)",
  },
  {
    id: "dsse-no-valid-sig",
    file: "packages/canon/src/dsse.ts",
    pkg: "packages/canon",
    find: "if (verified.size === 0) {",
    replace: "if (verified.size === 0 && false) {",
    why: "an envelope with no valid signature must not verify",
  },
  {
    id: "jcs-lone-surrogate",
    file: "packages/canon/src/jcs.ts",
    pkg: "packages/canon",
    find: "  if (at >= 0) throw new CanonicalizeError(`lone surrogate at index ${at}`);",
    replace:
      "  if (false && at >= 0) throw new CanonicalizeError(`lone surrogate at index ${at}`);",
    why: "a lone surrogate must not canonicalize (RFC 8785 requires valid UTF-16)",
  },
  {
    id: "jcs-key-order",
    file: "packages/canon/src/jcs.ts",
    pkg: "packages/canon",
    find: "return a < b ? -1 : a > b ? 1 : 0;",
    replace: "return a < b ? 1 : a > b ? -1 : 0;",
    why: "object keys must sort in UTF-16 code-unit order (digest stability)",
  },
  {
    id: "preimage-drift",
    file: "packages/checks/src/facts/preimage.ts",
    pkg: "packages/checks",
    find: "if (actual !== e.sha256) out.push",
    replace: "if (false && actual !== e.sha256) out.push",
    why: "an on-disk change since compile must be reported as pre-image drift",
  },
  {
    id: "path-deny",
    file: "packages/checks/src/predicates/path.ts",
    pkg: "packages/checks",
    find: "return ctx.facts.manifest.paths.filter(denied).map((p) =>",
    replace: "return ctx.facts.manifest.paths.filter((x) => false && denied(x)).map((p) =>",
    why: "a denied path must produce a path.deny finding",
  },
  {
    id: "gate-ask-off",
    file: "packages/mcp/src/gate.ts",
    pkg: "packages/mcp",
    find: "    if (pendingAsk !== undefined) return recorded(deny(pendingAsk));",
    replace: "",
    why: "a write matching a profile ask glob must be handed to the human (path.ask), not allowed",
  },
  {
    id: "gate-hard-ignored",
    file: "packages/mcp/src/gate.ts",
    pkg: "packages/mcp",
    find: "    if (p === undefined || d.ask || isHardCode(p.hard, d.code) || isSelfHardCode(d.code))",
    replace: "    if (p === undefined || d.ask || isSelfHardCode(d.code))",
    why: "a hard code must deny even in warn mode and with an agent override",
  },
  {
    id: "gate-override-no-reason",
    file: "packages/mcp/src/gate.ts",
    pkg: "packages/mcp",
    find: '    if (p.override && overrideReason !== undefined) kind = "override";',
    replace: '    if (p.override) kind = "override";',
    why: "an override must carry the agent's stated reason",
  },
  {
    id: "gate-outside-always",
    file: "packages/mcp/src/gate.ts",
    pkg: "packages/mcp",
    find: '          if (profile.outside !== "deny") {',
    replace: "          if (true) {",
    why: "outside: deny (the default) must keep ERR_CONTAINMENT for targets beyond the root",
  },
  {
    id: "roots-inside",
    file: "packages/mcp/src/roots.ts",
    pkg: "packages/mcp",
    find: "return c.startsWith(p.endsWith(path.sep) ? p : p + path.sep);",
    replace: "return c.startsWith(p);",
    why: "--root containment must be separator-aware (/r/ab is not inside /r/a)",
  },
  {
    id: "rollback-skip-step",
    file: "packages/apply/src/apply.ts",
    pkg: "packages/apply",
    find: "for (let i = j.steps.length - 1; i >= 0; i--) {",
    replace: "for (let i = j.steps.length - 1; i >= 1; i--) {",
    why: "rollback must replay every journal step (the first one included)",
  },
  {
    id: "recover-ignore-committing",
    file: "packages/apply/src/apply.ts",
    pkg: "packages/apply",
    find: 'if (j.phase === "committing" || j.phase === "rolling-back") {',
    replace: 'if (j.phase === "rolling-back") {',
    why: "crash recovery must roll back a journal left in phase committing",
  },
  {
    id: "journal-backup-containment",
    file: "packages/apply/src/apply.ts",
    pkg: "packages/apply",
    find: "      if (step.backup !== undefined && step.backup !== backupRelOf(j.manifestDigest, step.path)) {",
    replace:
      "      if (false && step.backup !== undefined && step.backup !== backupRelOf(j.manifestDigest, step.path)) {",
    why: "a planted journal whose backup points outside its own backup set is ERR_CONTAINMENT",
  },
  {
    id: "reserved-dir-case",
    file: "packages/apply/src/contain.ts",
    pkg: "packages/apply",
    find: 'return first.normalize("NFC").toLowerCase() === RESERVED_DIR;',
    replace: 'return first.normalize("NFC") === RESERVED_DIR;',
    why: ".AXIOM/x must be refused like .axiom/x (case-insensitive reserved dir)",
  },
  {
    id: "lock-never-locked",
    file: "packages/apply/src/lock.ts",
    pkg: "packages/apply",
    find: '      if (now >= deadline) {\n        throw new AxiomError("ERR_LOCKED", "another apply holds the root lock", {',
    replace:
      '      if (false && now >= deadline) {\n        throw new AxiomError("ERR_LOCKED", "another apply holds the root lock", {',
    why: "a held root lock must surface ERR_LOCKED after the wait deadline",
  },
  {
    id: "chain-prev-mismatch",
    file: "packages/apply/src/journal.ts",
    pkg: "packages/apply",
    find: 'if (entry.prev !== prev) return { good, firstBad: { seq, reason: "prev-mismatch" } };',
    replace: "",
    why: "a journal chain entry whose prev hash does not match must be reported as broken",
  },
  {
    id: "gate-fail-open-always",
    file: "packages/mcp/src/gate.ts",
    pkg: "packages/mcp",
    find: '    if (opts.failOpen === true) {\n      log("warn", `${why} — failing open (--fail-open)`);',
    replace: '    if (true) {\n      log("warn", `${why} — failing open (--fail-open)`);',
    why: "an internal error must deny (fail-closed) unless --fail-open was passed",
  },
  {
    id: "force-push-cluster",
    file: "packages/mcp/src/command-rules.ts",
    pkg: "packages/mcp",
    find: '(o) => longOpt(o, "force-with-lease", 3) || longOpt(o, "mirror", 2) || shortHas(o, "f"),',
    replace: '(o) => longOpt(o, "force-with-lease", 3) || longOpt(o, "mirror", 2),',
    why: "git push -uf / -fu (short-flag clusters) must be detected as a force-push",
  },
  {
    id: "shell-lex-newline",
    file: "packages/mcp/src/shell-lex.ts",
    pkg: "packages/mcp",
    find: '    if (c === "\\n") {\n      push(false);',
    replace: '    if (false && c === "\\n") {\n      push(false);',
    why: "a newline separates shell segments (a second command on its own line is judged)",
  },
  {
    id: "override-reason-words",
    file: "packages/mcp/src/gate.ts",
    pkg: "packages/mcp",
    find: "return words.length >= 3 && letters >= 12;",
    replace: "return letters >= 12;",
    why: "an override reason needs >= 3 words (one long token is not a reason)",
  },
  {
    id: "gate-hard-first",
    file: "packages/mcp/src/gate.ts",
    pkg: "packages/mcp",
    find: "const v = blocking.find((x) => isHardCode(profile.hard, x.id)) ?? blocking[0];",
    replace: "const v = blocking[0];",
    why: "when several rules match, the hard one decides the verdict",
  },
  {
    id: "glob-nocase-default",
    file: "packages/checks/src/predicates/util.ts",
    pkg: "packages/checks",
    find: '  return platform === "win32" || platform === "darwin";',
    replace: "  return false;",
    why: "path globs default to case-insensitive on win32/darwin (.ENV is .env)",
  },
  {
    id: "daemon-mac-skip",
    pkg: "packages/mcp",
    file: "packages/mcp/src/daemon-client.ts",
    find: "if (exit < 0 || !verifyDaemonMac(key, nonce, exit, out, mac)) {",
    replace: "if (exit < 0) {",
    why: "a daemon verdict without a valid x-axiom-mac must not be trusted",
  },
  {
    id: "ref-cas-rehash",
    file: "packages/plan/src/ref.ts",
    pkg: "packages/plan",
    find: "const actual = sha256Hex(bytes);\n  if (actual !== hex) {",
    replace: "const actual = sha256Hex(bytes);\n  if (false && actual !== hex) {",
    why: "a poisoned CAS entry under a pinned ref digest is ERR_DIGEST_MISMATCH",
  },
  // --- 4.0: decision-journal hash chain (S-1414, D-36) -----------------------------------------
  {
    id: "chain-seq-off-by-one",
    file: "packages/mcp/src/decisions.ts",
    pkg: "packages/mcp",
    find: "    line.seq = tail.seq + 1;",
    replace: "    line.seq = tail.seq;",
    why: "each appended line takes the next 1-based seq (lines.map(seq) must be [1,2,3])",
  },
  {
    id: "chain-prev-not-hash",
    file: "packages/mcp/src/decisions.ts",
    pkg: "packages/mcp",
    find: "    line.prev = tail.hash;",
    replace: '    line.prev = "";',
    why: "a line links to sha256 of the PREVIOUS line's bytes, not to nothing",
  },
  {
    id: "chain-head-seq",
    file: "packages/mcp/src/decisions.ts",
    pkg: "packages/mcp",
    find: "seq: tail.seq + 1, hash: lineHash(text) });",
    replace: "seq: tail.seq, hash: lineHash(text) });",
    why: "the head records the NEW line's seq, so an O(1) append links to the right tail",
  },
  {
    id: "chain-unknown-sentinel",
    file: "packages/mcp/src/decisions.ts",
    pkg: "packages/mcp",
    find: "  if (tail === undefined) line.prev = DECISIONS_UNKNOWN_PREV;",
    replace: "  if (tail === undefined) line.prev = EMPTY_HASH;",
    why: "a line written without the lock is the documented `unknown` gap, not a forged anchor",
  },
  {
    id: "chain-pruned-sentinel",
    file: "packages/mcp/src/decisions.ts",
    pkg: "packages/mcp",
    find: "      if (got === undefined || got === DECISIONS_UNKNOWN_PREV || got === DECISIONS_PRUNED_PREV) {",
    replace: "      if (got === undefined || got === DECISIONS_UNKNOWN_PREV) {",
    why: "a `pruned` anchor after retention is a gap, never a broken chain",
  },
  {
    id: "chain-break-vs-gap",
    file: "packages/mcp/src/decisions.ts",
    pkg: "packages/mcp",
    find: '        else breaks.push({ file: f.name, seq: i + 1, reason: "prev-mismatch" });',
    replace: "        else gaps++;",
    why: "a real prev mismatch is a BREAK (verifyDecisions.ok false), not a tolerated gap",
  },
  {
    id: "chain-rechain-anchor",
    file: "packages/mcp/src/decisions.ts",
    pkg: "packages/mcp",
    find: "  let prev = DECISIONS_PRUNED_PREV;",
    replace: "  let prev = EMPTY_HASH;",
    why: "retention re-links the first surviving line at the `pruned` sentinel (a reported gap)",
  },
  {
    id: "chain-rechain-seq",
    file: "packages/mcp/src/decisions.ts",
    pkg: "packages/mcp",
    find: "    const text = JSON.stringify({ ...head, seq: i + 1, prev });",
    replace: "    const text = JSON.stringify({ ...head, seq: i, prev });",
    why: "a re-linked chain restarts seq at 1, so the surviving lines number 1,2,...",
  },
  // --- 4.0: journal redaction (S-1316, D-45) ----------------------------------------------------
  {
    id: "redact-command",
    file: "packages/mcp/src/decisions.ts",
    pkg: "packages/mcp",
    find: "  if (out.command !== undefined) out.command = redactText(out.command);",
    replace: "  if (false && out.command !== undefined) out.command = redactText(out.command);",
    why: "the journaled shell command is redacted before it is written to disk",
  },
  {
    id: "redact-reason",
    file: "packages/mcp/src/decisions.ts",
    pkg: "packages/mcp",
    find: "  if (out.reason !== undefined) out.reason = redactText(out.reason);",
    replace: "  if (false && out.reason !== undefined) out.reason = redactText(out.reason);",
    why: "a deny reason that quotes a secret is redacted before it is written",
  },
  {
    id: "redact-override-reason",
    file: "packages/mcp/src/decisions.ts",
    pkg: "packages/mcp",
    find: "  if (out.override_reason !== undefined) out.override_reason = redactText(out.override_reason);",
    replace:
      "  if (false && out.override_reason !== undefined) out.override_reason = redactText(out.override_reason);",
    why: "an override reason that quotes a secret is redacted before it is written",
  },
  {
    id: "redact-subject",
    file: "packages/mcp/src/decisions.ts",
    pkg: "packages/mcp",
    find: "  return sha256Hex(subject).slice(0, 16);",
    replace: "  return subject;",
    why: "principal.subject is sha256(username)[:16], not the raw OS user",
  },
  // --- 4.0: built-in self-protection hard set (D-49 / S-1410) -----------------------------------
  {
    id: "self-hard-tree-delete",
    file: "packages/mcp/src/self-protect.ts",
    pkg: "packages/mcp",
    find: '  return code === SELF_PROTECT_CODE || code === SELF_TREE_DELETE_CODE || code === "self.uninstall";',
    replace: "  return code === SELF_PROTECT_CODE;",
    why: "self.treeDelete and self.uninstall are in the never-relaxed hard set",
  },
  // --- 4.0: the checks policy floor (D-50, A1-6/A2-6) -------------------------------------------
  {
    id: "floor-redefine-allowed",
    file: "packages/checks/src/run.ts",
    pkg: "packages/checks",
    find: "    if (existing !== undefined) {",
    replace: "    if (false) {",
    why: "a plan check that redefines a profile check is ERR_POLICY_FLOOR, not an override",
  },
  {
    id: "floor-identical-refused",
    file: "packages/checks/src/run.ts",
    pkg: "packages/checks",
    find: "      if (checksIdentical(existing, c)) continue; // identical: the profile's copy already ran",
    replace: "      if (false) continue; // identical: the profile's copy already ran",
    why: "a structurally identical plan check is accepted (the profile's copy already ran)",
  },
  {
    id: "floor-guard-external",
    file: "packages/checks/src/run.ts",
    pkg: "packages/checks",
    find: '    if (c.predicate === "guard.external" && profile.facts.allowPlanGuards !== true) {',
    replace: "    if (false) {",
    why: "a plan may not add guard.external unless the profile sets facts.allowPlanGuards",
  },
  // --- 4.0: $ref-on-wire (MC-17) ---------------------------------------------------------------
  {
    id: "wire-reused-ref",
    file: "packages/mcp/src/jsonschema.ts",
    pkg: "packages/mcp",
    find: '    reused: "inline",',
    replace: '    reused: "ref",',
    why: "tool input/output schemas inline at reuse: a $ref/$defs on the wire 400s some clients",
  },
];

const sha = (b) => createHash("sha256").update(b).digest("hex");
const args = process.argv.slice(2);
const only = args
  .find((a) => a.startsWith("--only="))
  ?.slice(7)
  .split(",")
  .filter(Boolean);

if (args.includes("--list")) {
  for (const m of MUTANTS) console.log(`${m.id.padEnd(24)} ${m.file}  — ${m.why}`);
  process.exit(0);
}

// Fast pre-check: every anchor must be present and unique in its file. No tests are run, so this
// catches a stale catalog (a line moved or was reworded) in milliseconds instead of minutes.
if (args.includes("--check-anchors")) {
  let bad = 0;
  for (const m of MUTANTS) {
    const text = readFileSync(join(ROOT, m.file), "utf8");
    const at = text.indexOf(m.find);
    if (at === -1) {
      console.error(`MISSING     ${m.id}  (${m.file})`);
      bad++;
    } else if (text.indexOf(m.find, at + 1) !== -1) {
      console.error(`NOT-UNIQUE  ${m.id}  (${m.file})`);
      bad++;
    }
  }
  console.log(
    bad === 0
      ? `OK    mutation-smoke: ${MUTANTS.length} anchors present and unique`
      : `FAIL  mutation-smoke: ${bad} anchor problem(s) in ${MUTANTS.length} mutants`,
  );
  process.exit(bad === 0 ? 0 : 1);
}

const selected = only ? MUTANTS.filter((m) => only.includes(m.id)) : MUTANTS;
if (only && selected.length !== only.length) {
  console.error(
    `unknown mutant id in --only: ${only.filter((o) => !MUTANTS.some((m) => m.id === o)).join(",")}`,
  );
  process.exit(2);
}

// Recover from an interrupted earlier run before touching anything.
for (const f of new Set(MUTANTS.map((m) => m.file))) {
  const bak = join(ROOT, `${f}.mutation-smoke.bak`);
  if (existsSync(bak)) {
    renameSync(bak, join(ROOT, f));
    console.error(`restored ${f} from an interrupted run`);
  }
}

const vitest = join(ROOT, "node_modules", "vitest", "vitest.mjs");
function runTests(pkgDir) {
  const r = spawnSync(process.execPath, [vitest, "run", "--reporter=dot", "--bail=1"], {
    cwd: join(ROOT, pkgDir),
    encoding: "utf8",
    env: { ...process.env, CI: "true", FORCE_COLOR: "0" },
    maxBuffer: 64 * 1024 * 1024,
  });
  return r.status ?? 1;
}

// Baseline: every package involved must be green unmutated, or "killed" means nothing.
// The catalog is the contract: a missing `pkg` makes the baseline run tests in `undefined` (which
// used to crash with ERR_INVALID_ARG_TYPE before any mutation), and a missing `file` would make a
// mutant silently unkillable. Refuse the whole run instead - the same fail-closed shape as the
// guards' self-tests.
for (const m of MUTANTS) {
  // `replace` may legitimately be "" (a mutation that deletes the matched line); every other field
  // has to be a non-empty string, or the mutant cannot be located, applied or explained.
  for (const field of ["pkg", "file", "find", "why"]) {
    if (typeof m[field] !== "string" || m[field] === "") {
      console.error(`FAIL  mutation-smoke: mutant ${m.id} has no ${field}`);
      process.exit(1);
    }
  }
  if (typeof m.replace !== "string") {
    console.error(`FAIL  mutation-smoke: mutant ${m.id} has no replace`);
    process.exit(1);
  }
}
const pkgs = [...new Set(selected.map((m) => m.pkg))];
for (const p of pkgs) {
  if (runTests(p) !== 0) {
    console.error(`FAIL  mutation-smoke: baseline tests of ${p} are red — fix them first`);
    process.exit(1);
  }
}

const survivors = [];
let killed = 0;
for (const m of selected) {
  const abs = join(ROOT, m.file);
  const original = readFileSync(abs);
  const text = original.toString("utf8");
  const at = text.indexOf(m.find);
  if (at === -1 || text.indexOf(m.find, at + 1) !== -1) {
    console.error(
      `FAIL  mutation-smoke: anchor for ${m.id} is ${at === -1 ? "missing" : "not unique"} in ${m.file} — update the catalog`,
    );
    process.exit(1);
  }
  const bak = `${abs}.mutation-smoke.bak`;
  writeFileSync(bak, original);
  let code;
  try {
    writeFileSync(abs, text.slice(0, at) + m.replace + text.slice(at + m.find.length));
    code = runTests(m.pkg);
  } finally {
    writeFileSync(abs, original);
    rmSync(bak);
  }
  if (sha(readFileSync(abs)) !== sha(original)) {
    console.error(`FAIL  mutation-smoke: restore of ${m.file} failed - check the file by hand`);
    process.exit(1);
  }
  if (code === 0) {
    survivors.push(m);
    console.log(`SURVIVED ${m.id}  (${m.why})`);
  } else {
    killed++;
    console.log(`killed   ${m.id}`);
  }
}

if (survivors.length > 0) {
  console.error(
    `FAIL  mutation-smoke: ${survivors.length} of ${selected.length} mutants survived: ${survivors.map((m) => m.id).join(", ")}`,
  );
  process.exit(1);
}
console.log(`OK    mutation-smoke: ${killed} of ${selected.length} mutants killed`);
