import { execFile, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readDecisions } from "./decisions.js";
import {
  allowDocument,
  classifyTool,
  DEFAULT_GATE_PROFILE,
  extractShellWriteTargets,
  extractTargets,
  GATE_DENY_EXIT_DEFAULT,
  GATE_EXIT_ALLOW,
  GATE_EXIT_DENY,
  GATE_STEER_HINT,
  GateProfileSchema,
  gateMain,
  gitCommonDir,
  isWriteTool,
  loadGateProfile,
  normalizePayload,
  PATH_ASK_CODE,
  parseApplyPatch,
  readStdin,
  runGate,
  STEER_REQUIRE_CODE,
} from "./gate.js";
import {
  allowStdout,
  fastAllow,
  formatFromArgv,
  GATE_FORMATS,
  type GateFormat,
} from "./gate-fast.js";
import { tmpRepo } from "./test-helpers.js";

const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(here, "..", "dist", "cli.js");
const hasDist = existsSync(CLI);

const AWS_KEY = `AKIA${"ABCDEFGHIJKLMNOP"}`;

function claude(tool: string, input: Record<string, unknown>, cwd: string): string {
  return JSON.stringify({
    session_id: "s1",
    hook_event_name: "PreToolUse",
    cwd,
    tool_name: tool,
    tool_input: input,
  });
}

/** Copilot CLI: camelCase and `toolArgs` as a JSON string (verified against GitHub docs). */
function copilot(tool: string, args: Record<string, unknown>, cwd: string): string {
  return JSON.stringify({
    sessionId: "s1",
    timestamp: 1,
    cwd,
    toolName: tool,
    toolArgs: JSON.stringify(args),
  });
}

/**
 * Load-aware budgets — budgets, never assertions.
 *
 * Measured 2026-11-29: at the default `pnpm test` parallelism on a busy machine
 * "gate: latency > 200 mixed payloads …" hit its 60 s `testTimeout`, and on a less loaded run it
 * measured p95 115.45 ms against the 120 ms budget — a margin too thin to judge. The decision
 * assertions are the contract and stay unconditional.
 *
 * Mirrors scripts/check-cold-start.mjs / scripts/check-gate-latency.mjs: time a bare `node -e 0`
 * (7 runs, median). A median ≤ 60 ms is an idle box (factor 1) and the latency budget is judged;
 * above LOADED_BASELINE_MS (90 ms) the box is too busy to judge it, so the budget is NOT JUDGED —
 * reported, never a silent pass, never deleted — and the test's own timeout scales, capped at 8.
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

const NODE_START_MS = nodeStartMedianMs();
/** Bare `node -e 0` median above which a local box is too busy to judge a latency budget. */
const LOADED_BASELINE_MS = 90;
const LOADED_BOX = NODE_START_MS > LOADED_BASELINE_MS;
/** Wall-clock budget multiplier: 1 when `node -e 0` starts in ≤ 60 ms, up to 8 on a loaded box. */
const LOAD_FACTOR = Math.min(8, Math.max(1, NODE_START_MS / 60));
/** This package's vitest `testTimeout` (packages/mcp/vitest.config.ts), scaled by the load. */
const TIMEOUT_MS = 60_000 * LOAD_FACTOR;
/** The latency case is named "NOT JUDGED" on a loaded box so the run never reads as a silent pass. */
const LATENCY_TEST_NAME = LOADED_BOX
  ? "200 mixed payloads: every decision is correct; p95 < 120 ms in-process (NOT JUDGED: machine under load)"
  : "200 mixed payloads: every decision is correct; p95 < 120 ms in-process";

// Budgets are raised here for the whole file. A per-test third `it(...)` argument was deliberately
// not used: Biome only hugs the 2-argument `it(name, async () => {})` test-call shape, so any third
// argument makes it expand the call and re-indent the body — rewriting the assertions this change
// must leave byte-identical. `vi.setConfig` touches no test body, the correctness assertions are
// untouched, and on an idle box TIMEOUT_MS equals the configured 60 s.
vi.setConfig({ testTimeout: TIMEOUT_MS });

describe("gate: payload normalisation", () => {
  it("accepts snake_case, camelCase and stringified toolArgs", () => {
    const a = normalizePayload({ tool_name: "Write", tool_input: { file_path: "a" }, cwd: "/r" });
    const b = normalizePayload({ toolName: "Write", toolInput: { filePath: "a" }, cwd: "/r" });
    const c = normalizePayload({ toolName: "Write", toolArgs: '{"path":"a"}' });
    expect(a).toStrictEqual({ toolName: "Write", cwd: "/r", input: { file_path: "a" } });
    expect(b).toStrictEqual({ toolName: "Write", cwd: "/r", input: { filePath: "a" } });
    expect(c).toStrictEqual({ toolName: "Write", cwd: undefined, input: { path: "a" } });
    expect(normalizePayload({ cwd: "/r" })).toBeUndefined();
    expect(normalizePayload("nope")).toBeUndefined();
  });

  it.each([
    ["Write", true],
    ["Edit", true],
    ["MultiEdit", true],
    ["NotebookEdit", true],
    ["create_file", true],
    ["replace_string_in_file", true],
    ["insert_edit_into_file", true],
    ["apply_patch", true],
    ["multi_replace_string_in_file", true],
    ["edit_notebook_file", true],
    ["write", true],
    ["edit", true],
    ["Read", false],
    ["read_file", false],
    // 3.0: creating a directory (e.g. .git/hooks) is a write.
    ["create_directory", true],
    ["rename_file", true],
    ["move_file", true],
    ["list_dir", false],
    ["Bash", false],
    ["grep_search", false],
  ])("isWriteTool(%s) = %s", (name, expected) => {
    expect(isWriteTool(name)).toBe(expected);
  });

  it.each([
    ["Bash", "shell"],
    ["run_in_terminal", "shell"],
    ["execute_command", "shell"],
    ["Write", "write"],
    ["apply_patch", "write"],
    ["Read", "other"],
    ["list_dir", "other"],
  ])("classifyTool(%s) = %s", (name, cls) => {
    expect(classifyTool(name)).toBe(cls);
  });

  it("extractShellWriteTargets: redirections, write commands, git write subcommands; flags/substitutions/devices skipped", () => {
    const paths = (cmd: string) => extractShellWriteTargets(cmd).map((t) => `${t.op}:${t.rawPath}`);
    expect(paths("echo a > out.txt")).toEqual(["write:out.txt"]);
    expect(paths("echo a >> 'my file.txt'")).toEqual(["write:my file.txt"]);
    expect(paths('cmd 2>&1 > "q.log"')).toEqual(["write:q.log"]);
    expect(paths("echo a > /dev/null")).toEqual([]);
    expect(paths("rm -rf a b")).toEqual(["delete:a", "delete:b"]);
    expect(paths("mv -f src dst")).toEqual(["write:dst"]);
    expect(paths("cp -r a/ b/")).toEqual(["write:b/"]);
    expect(paths("tee -a x.log y.log")).toEqual(["write:x.log", "write:y.log"]);
    expect(paths("sed -i 's/a/b/g' f.txt")).toEqual(["write:f.txt"]);
    expect(paths("sed 's/a/b/g' f.txt")).toEqual([]);
    expect(paths("sed -i.bak -e 's/a/b/' f.txt")).toEqual(["write:f.txt"]);
    expect(paths("dd if=/dev/zero of=big.bin")).toEqual(["write:big.bin"]);
    expect(paths("git checkout -- a.ts b.ts")).toEqual(["write:a.ts", "write:b.ts"]);
    expect(paths("git rm cached.txt")).toEqual(["delete:cached.txt"]);
    expect(paths("git clean -fd")).toEqual(["delete:."]);
    expect(paths("git reset --hard")).toEqual(["delete:."]);
    expect(paths("git status && git log")).toEqual([]);
    expect(paths("FOO=1 sudo rm x")).toEqual(["delete:x"]);
    expect(paths("echo $X > $(mktemp)")).toEqual([]);
    expect(paths("ls; pwd | grep x")).toEqual([]);
    expect(paths("Remove-Item -Recurse .git")).toEqual(["delete:.git"]);
    expect(paths('Set-Content -Path ".env" -Value "x"')).toEqual(["write:.env"]);
  });

  it("extracts Claude MultiEdit new_strings and Copilot multi_replace filePaths", () => {
    const multi = extractTargets({
      toolName: "MultiEdit",
      cwd: undefined,
      input: {
        file_path: "src/a.ts",
        edits: [
          { old_string: "x", new_string: "y" },
          { old_string: "p", new_string: "q" },
        ],
      },
    });
    expect(multi.targets).toStrictEqual([{ rawPath: "src/a.ts", op: "write", content: "y\nq" }]);
    expect(multi.cls).toBe("write");
    expect(multi.undetermined).toBe(false);
    const mr = extractTargets({
      toolName: "multi_replace_string_in_file",
      cwd: undefined,
      input: {
        replacements: [
          { filePath: "a.ts", oldString: "1", newString: "2" },
          { filePath: "b.ts", oldString: "1", newString: "3" },
          { filePath: "a.ts", oldString: "4", newString: "5" },
        ],
      },
    });
    expect(mr.targets.map((t) => t.rawPath)).toStrictEqual(["a.ts", "b.ts"]);
    expect(mr.targets[0]?.content).toBe("2\n5");
  });

  it("parses apply_patch headers and collects + lines as content", () => {
    const patch = [
      "*** Begin Patch",
      "*** Update File: src/x.ts",
      "@@ fn",
      "-old",
      "+new line",
      "+second",
      "*** Add File: pnpm-lock.yaml",
      "+lockfileVersion: 9",
      "*** Delete File: old.txt",
      "*** End Patch",
    ].join("\n");
    expect(parseApplyPatch(patch)).toStrictEqual([
      { rawPath: "src/x.ts", op: "write", content: "new line\nsecond" },
      { rawPath: "pnpm-lock.yaml", op: "write", content: "lockfileVersion: 9" },
      { rawPath: "old.txt", op: "delete", content: undefined },
    ]);
  });
});

describe("gate: profile", () => {
  let repo: Awaited<ReturnType<typeof tmpRepo>>;
  let home: Awaited<ReturnType<typeof tmpRepo>>;
  beforeEach(async () => {
    repo = await tmpRepo("axiom-gate-");
    home = await tmpRepo("axiom-gate-home-");
  });
  afterEach(async () => {
    await repo.cleanup();
    await home.cleanup();
  });

  it("schema: tolerant object (unknown keys stripped), defaults deny=[] noSecrets=true pii=false steer=off record=false undo=false shadow=false", () => {
    expect(GateProfileSchema.parse({})).toStrictEqual({
      deny: [],
      ask: [],
      noSecrets: true,
      pii: false,
      steer: "off",
      steerGlobs: [],
      record: false,
      undo: false,
      shadow: false,
      mode: "enforce",
      hard: [],
      override: false,
      outside: "deny",
    });
    // 3.0 (D-42): unknown keys are ignored (the gate warns about them), never a deny-all.
    expect(GateProfileSchema.parse({ deny: [], extra: 1 })).not.toHaveProperty("extra");
    expect(GateProfileSchema.safeParse({ maxBytes: 0 }).success).toBe(false);
    expect(GateProfileSchema.safeParse({ steer: "always" }).success).toBe(false);
    expect(GateProfileSchema.safeParse(DEFAULT_GATE_PROFILE).success).toBe(true);
  });

  it("search order: --profile > <root>/.axiom > ~/.axiom > builtin", async () => {
    const builtin = await loadGateProfile({ root: repo.root, home: home.root });
    expect(builtin.source).toBe("builtin");
    expect(builtin.profile).toStrictEqual(DEFAULT_GATE_PROFILE);

    await mkdir(join(home.root, ".axiom"), { recursive: true });
    await writeFile(join(home.root, ".axiom", "gate-profile.json"), '{"deny":["home/**"]}');
    expect(
      (await loadGateProfile({ root: repo.root, home: home.root })).profile.deny,
    ).toStrictEqual(["home/**"]);

    await mkdir(join(repo.root, ".axiom"), { recursive: true });
    await writeFile(join(repo.root, ".axiom", "gate-profile.json"), '{"deny":["repo/**"]}');
    expect(
      (await loadGateProfile({ root: repo.root, home: home.root })).profile.deny,
    ).toStrictEqual(["repo/**"]);

    const explicit = join(repo.root, "custom.json");
    await writeFile(explicit, '{"deny":["custom/**"],"noSecrets":false}');
    const r = await loadGateProfile({ root: repo.root, home: home.root, profilePath: explicit });
    expect(r.profile).toStrictEqual({
      deny: ["custom/**"],
      ask: [],
      noSecrets: false,
      pii: false,
      steer: "off",
      steerGlobs: [],
      record: false,
      undo: false,
      shadow: false,
      mode: "enforce",
      hard: [],
      override: false,
      outside: "deny",
    });
    expect(r.source).toBe(explicit);
  });

  it("explicit --profile that is missing or invalid is an error (not a silent fallback)", async () => {
    await expect(
      loadGateProfile({
        root: repo.root,
        home: home.root,
        profilePath: join(repo.root, "nope.json"),
      }),
    ).rejects.toThrow(/not found/);
    const bad = join(repo.root, "bad.json");
    await writeFile(bad, '{"deny":"not-an-array"}');
    await expect(
      loadGateProfile({ root: repo.root, home: home.root, profilePath: bad }),
    ).rejects.toThrow(/invalid gate profile/);
  });
});

describe("gate: decisions", () => {
  let repo: Awaited<ReturnType<typeof tmpRepo>>;
  let home: Awaited<ReturnType<typeof tmpRepo>>;
  beforeEach(async () => {
    repo = await tmpRepo("axiom-gate-");
    home = await tmpRepo("axiom-gate-home-");
    await mkdir(join(repo.root, "src"), { recursive: true });
  });
  afterEach(async () => {
    await repo.cleanup();
    await home.cleanup();
  });

  const opts = () => ({ home: home.root });

  it("Claude Write to an ordinary path → allow, exit 0; builtin steer=hint hints once per session", async () => {
    const r = await runGate(
      claude("Write", { file_path: join(repo.root, "src", "a.ts"), content: "ok" }, repo.root),
      opts(),
    );
    expect(r.decision).toBe("allow");
    expect(r.exitCode).toBe(GATE_EXIT_ALLOW);
    expect(r.hint).toBe(GATE_STEER_HINT);
    expect(JSON.parse(r.stdout ?? "{}")).toStrictEqual({
      hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: GATE_STEER_HINT },
    });
    expect(r.stderr).toStrictEqual([]);
    const again = await runGate(
      claude("Write", { file_path: join(repo.root, "src", "b.ts"), content: "ok" }, repo.root),
      opts(),
    );
    expect(again.decision).toBe("allow");
    expect(again.stdout).toBeUndefined();
    expect(again.hint).toBeUndefined();
  });

  it("Claude Write to .env → deny path.deny, exit 0 + Claude JSON on stdout (D-35)", async () => {
    const r = await runGate(
      claude("Write", { file_path: ".env", content: "X=1" }, repo.root),
      opts(),
    );
    expect(r.decision).toBe("deny");
    expect(r.exitCode).toBe(GATE_DENY_EXIT_DEFAULT);
    expect(GATE_DENY_EXIT_DEFAULT).toBe(0);
    expect(r.code).toBe("path.deny");
    expect(r.path).toBe(".env");
    expect(r.stderr[0]).toMatch(/^AXIOM GATE DENY path\.deny: .* \(\.env\)$/);
    const json = JSON.parse(r.stdout ?? "{}") as {
      hookSpecificOutput: { hookEventName: string; permissionDecision: string };
    };
    expect(json.hookSpecificOutput.hookEventName).toBe("PreToolUse");
    expect(json.hookSpecificOutput.permissionDecision).toBe("deny");
  });

  it("denyExit: 2 restores the exit-code deny for harnesses without a JSON contract", async () => {
    const r = await runGate(claude("Write", { file_path: ".env", content: "" }, repo.root), {
      ...opts(),
      denyExit: 2,
    });
    expect(r.decision).toBe("deny");
    expect(r.exitCode).toBe(GATE_EXIT_DENY);
    expect(r.stdout).toContain('"permissionDecision":"deny"');
  });

  it("Copilot create_file with an AWS key in content → deny content.noSecrets.awsKey", async () => {
    const r = await runGate(
      copilot(
        "create_file",
        { filePath: "src/cfg.ts", content: `const k = "${AWS_KEY}";` },
        repo.root,
      ),
      opts(),
    );
    expect(r.decision).toBe("deny");
    expect(r.code).toBe("content.noSecrets.awsKey");
    expect(r.path).toBe("src/cfg.ts");
  });

  it("PII (maintainer e-mail) passes the default gate; `pii: true` in the profile denies it", async () => {
    const payload = copilot(
      "create_file",
      { filePath: "pyproject.toml", content: 'authors = [{ email = "hs@ox.cx" }]' },
      repo.root,
    );
    const allow = await runGate(payload, opts());
    expect(allow.decision).toBe("allow");

    await mkdir(join(repo.root, ".axiom"), { recursive: true });
    await writeFile(join(repo.root, ".axiom", "gate-profile.json"), '{"pii":true}');
    const deny = await runGate(payload, opts());
    expect(deny.decision).toBe("deny");
    expect(deny.code).toBe("content.noSecrets.email");
    await rm(join(repo.root, ".axiom"), { recursive: true, force: true });
  });

  it("Copilot apply_patch touching pnpm-lock.yaml → deny path.deny", async () => {
    const patch = "*** Begin Patch\n*** Update File: pnpm-lock.yaml\n+x\n*** End Patch";
    const r = await runGate(copilot("apply_patch", { input: patch }, repo.root), opts());
    expect(r.decision).toBe("deny");
    expect(r.code).toBe("path.deny");
    expect(r.path).toBe("pnpm-lock.yaml");
  });

  it("apply_patch with only safe files → allow", async () => {
    const patch = "*** Begin Patch\n*** Update File: src/a.ts\n+const a = 1;\n*** End Patch";
    const r = await runGate(copilot("apply_patch", { input: patch }, repo.root), opts());
    expect(r.decision).toBe("allow");
  });

  it("..\\..\\x escapes root → deny ERR_CONTAINMENT (both casings)", async () => {
    const a = await runGate(
      claude("Write", { file_path: "..\\..\\x", content: "" }, repo.root),
      opts(),
    );
    const b = await runGate(
      copilot("create_file", { filePath: "../../x", content: "" }, repo.root),
      opts(),
    );
    expect(a.decision).toBe("deny");
    expect(a.code).toBe("ERR_CONTAINMENT");
    expect(b.code).toBe("ERR_CONTAINMENT");
  });

  it("absolute path outside root → deny ERR_CONTAINMENT", async () => {
    const r = await runGate(
      claude("Write", { file_path: join(home.root, "x.ts"), content: "" }, repo.root),
      opts(),
    );
    expect(r.code).toBe("ERR_CONTAINMENT");
  });

  it("CON.txt → deny ERR_PATH_RESERVED_NAME; NTFS ADS → ERR_PATH_INVALID_CHAR", async () => {
    const con = await runGate(
      claude("Write", { file_path: "src/CON.txt", content: "" }, repo.root),
      opts(),
    );
    expect(con.decision).toBe("deny");
    expect(con.code).toBe("ERR_PATH_RESERVED_NAME");
    const ads = await runGate(
      claude("Write", { file_path: "src/a.txt:stream", content: "" }, repo.root),
      opts(),
    );
    expect(ads.code).toBe("ERR_PATH_INVALID_CHAR");
  });

  it("read-only tool → allow without touching the filesystem", async () => {
    const r = await runGate(
      claude("Read", { file_path: "/etc/passwd" }, "/definitely/not/a/dir"),
      opts(),
    );
    expect(r.decision).toBe("allow");
    expect(r.verdict).toBe("allow");
    expect(r.toolClass).toBe("other");
    expect(r.exitCode).toBe(GATE_EXIT_ALLOW);
  });

  it("D-18 fail-closed: malformed JSON → deny ERR_INTERNAL; --fail-open → allow with a warn; legacy --strict is a no-op", async () => {
    const closed = await runGate("{not json", opts());
    expect(closed.decision).toBe("deny");
    expect(closed.exitCode).toBe(GATE_DENY_EXIT_DEFAULT);
    expect(closed.stdout).toContain('"permissionDecision":"deny"');
    expect(closed.code).toBe("ERR_INTERNAL");
    expect(closed.reason).toMatch(/--fail-open/);
    const open = await runGate("{not json", { ...opts(), failOpen: true });
    expect(open.decision).toBe("allow");
    expect(open.exitCode).toBe(GATE_EXIT_ALLOW);
    expect(open.stderr.some((l) => l.startsWith("AXIOM GATE WARN") && /--fail-open/.test(l))).toBe(
      true,
    );
    const strict = await runGate("{not json", { ...opts(), strict: true });
    expect(strict.decision).toBe("deny");
  });

  it("missing payload (stdin timeout) → allow with a warning (3.0); oversize stays fail-closed", async () => {
    const r = await runGate(undefined, opts());
    expect(r.decision).toBe("allow");
    expect(r.stderr.some((l) => /timeout or empty/.test(l))).toBe(true);
    const big = await runGate(undefined, { ...opts(), stdinTooLarge: true });
    expect(big.decision).toBe("deny");
    expect(big.code).toBe("ERR_INTERNAL");
  });

  it("D-18: a write-class tool with no recognised path key is denied ERR_UNSUPPORTED_OP (unknown write → deny), allowed with --fail-open", async () => {
    const payload = claude("Write", { output_location: "src/a.ts", content: "x" }, repo.root);
    const r = await runGate(payload, opts());
    expect(r.decision).toBe("deny");
    expect(r.code).toBe("ERR_UNSUPPORTED_OP");
    expect(r.reason).toMatch(/no recognised path key/);
    expect(r.toolClass).toBe("write");
    const open = await runGate(payload, { ...opts(), failOpen: true });
    expect(open.decision).toBe("allow");
  });

  it("deny stdout is ONE document readable by Claude (hookSpecificOutput), Copilot (flat) and log consumers (axiom.verdict, OWASP ACS)", async () => {
    const r = await runGate(
      claude("Write", { file_path: ".env", content: "X=1" }, repo.root),
      opts(),
    );
    const json = JSON.parse(r.stdout ?? "{}") as Record<string, unknown>;
    expect(json.hookSpecificOutput).toMatchObject({
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
    });
    expect(json.permissionDecision).toBe("deny");
    expect(typeof json.permissionDecisionReason).toBe("string");
    expect(json.axiom).toMatchObject({
      verdict: "deny",
      code: "path.deny",
      path: ".env",
      toolClass: "write",
      standard: "owasp-acs/0.1",
    });
    expect(r.verdict).toBe("deny");
  });

  describe("shell scan (D-18 heuristic)", () => {
    const sh = (command: string, cwd = repo.root) => claude("Bash", { command }, cwd);
    it("echo x > .env → deny path.deny", async () => {
      const r = await runGate(sh("echo SECRET=1 > .env"), opts());
      expect(r.decision).toBe("deny");
      expect(r.code).toBe("path.deny");
      expect(r.path).toBe(".env");
      expect(r.toolClass).toBe("shell");
    });
    it.each([
      ["rm -rf .git", ".git"],
      ["cat x | tee pnpm-lock.yaml", "pnpm-lock.yaml"],
      ["sed -i 's/a/b/' .env.local", ".env.local"],
      ["cp a.txt node_modules/x.js", "node_modules/x.js"],
      ["mv src/a.ts .axiom/lock", ".axiom/lock"],
      ["git checkout -- .env", ".env"],
      ['Set-Content -Path ".env" -Value "x"', ".env"],
    ])("%s → deny on %s", async (command, path) => {
      const r = await runGate(sh(command), opts());
      expect(r.decision).toBe("deny");
      expect(r.path).toBe(path);
    });
    it.each([
      "ls -la",
      "git status",
      "pnpm test",
      "echo hi > src/out.txt",
      "rm -rf dist",
      "cat .env",
      "grep -r TODO src",
      "echo x 2>&1 | tee src/log.txt",
      "curl https://example.com/.env",
    ])("%s → allow", async (command) => {
      const r = await runGate(sh(command), opts());
      expect(r.decision).toBe("allow");
      expect(r.toolClass).toBe("shell");
    });
    it("rm outside the root is ERR_CONTAINMENT (4.0 tracks a leading `cd`, so `cd src && … ../.env` resolves inside the root and is path.deny); a shell tool without a command string is allowed; --no-shell-scan allows everything", async () => {
      const out = await runGate(sh("rm -rf ../../elsewhere"), opts());
      expect(out.decision).toBe("deny");
      expect(out.code).toBe("ERR_CONTAINMENT");
      const cd = await runGate(sh("cd src && echo hi >> ../.env"), opts());
      expect(cd.decision).toBe("deny");
      // 4.0 (contract 3): a leading `cd <dir>` moves the relative operands that follow in the same
      // command, so `../.env` is `<root>/.env` — inside the root (no containment) and covered by
      // the default `.env` deny glob.
      expect(cd.code).toBe("path.deny");
      const none = await runGate(claude("Bash", { description: "noop" }, repo.root), opts());
      expect(none.decision).toBe("allow");
      const off = await runGate(sh("echo x > .env"), { ...opts(), noShellScan: true });
      expect(off.decision).toBe("allow");
    });
    it("git clean / reset --hard on the tree → deny with the built-in profile", async () => {
      expect((await runGate(sh("git clean -fdx"), opts())).decision).toBe("deny");
      expect((await runGate(sh("git reset --hard HEAD~1"), opts())).decision).toBe("deny");
      expect((await runGate(sh("git reset --soft HEAD~1"), opts())).decision).toBe("allow");
    });

    it("a hard code wins over an earlier soft match, never evaluation order (`profile.hard`)", async () => {
      // `git stash drop` matches TWO rules: `house.stashDrop` first, `house.stashBare` second. With
      // `house.stashBare` in `hard` the gate must answer the HARD verdict, even in warn mode, where
      // the first (relaxable) verdict alone would have been relaxed to an allow. Picking
      // `blocking[0]` instead (the mutant) lets an earlier soft rule shadow the hard one.
      const prof = join(repo.root, "hard-first.json");
      await writeFile(
        prof,
        JSON.stringify({ mode: "warn", hard: ["house.stashBare"], commands: { pack: "house" } }),
      );
      const r = await runGate(sh("git stash drop"), { ...opts(), profilePath: prof });
      expect(r.decision).toBe("deny");
      expect(r.code).toBe("house.stashBare");
    });
  });

  describe("root discovery (sub-directory cwd)", () => {
    it("cwd = <root>/apps/web still sees .git/** and .env at the repo root; --no-root-discovery does not", async () => {
      await mkdir(join(repo.root, ".git"), { recursive: true });
      await mkdir(join(repo.root, "apps", "web"), { recursive: true });
      const sub = join(repo.root, "apps", "web");
      const r = await runGate(
        claude("Write", { file_path: "../../.env", content: "x" }, sub),
        opts(),
      );
      expect(r.decision).toBe("deny");
      expect(r.code).toBe("path.deny");
      expect(r.path).toBe(".env");
      expect(r.root).toBe(await import("node:fs/promises").then((fs) => fs.realpath(repo.root)));
      const legacy = await runGate(
        claude("Write", { file_path: "../../.env", content: "x" }, sub),
        { ...opts(), noRootDiscovery: true },
      );
      expect(legacy.code).toBe("ERR_CONTAINMENT");
    });
    it("without any .git/.axiom ancestor the cwd itself is the root", async () => {
      await mkdir(join(repo.root, "plain"), { recursive: true });
      const r = await runGate(
        claude("Write", { file_path: "ok.ts", content: "x" }, join(repo.root, "plain")),
        opts(),
      );
      expect(r.decision).toBe("allow");
      expect(r.root?.endsWith("plain")).toBe(true);
    });
  });

  it("profile file overrides the default (deny src/**, noSecrets off)", async () => {
    await mkdir(join(repo.root, ".axiom"), { recursive: true });
    await writeFile(
      join(repo.root, ".axiom", "gate-profile.json"),
      JSON.stringify({ deny: ["src/**"], noSecrets: false }),
    );
    const denied = await runGate(
      claude("Write", { file_path: "src/a.ts", content: "" }, repo.root),
      opts(),
    );
    expect(denied.code).toBe("path.deny");
    // .env is no longer in the deny list and secrets are not scanned.
    const env = await runGate(
      claude("Write", { file_path: ".env", content: AWS_KEY }, repo.root),
      opts(),
    );
    expect(env.decision).toBe("allow");
  });

  it("allow globs and maxBytes are enforced when configured", async () => {
    const prof = join(repo.root, "p.json");
    await writeFile(prof, JSON.stringify({ allow: ["src/**"], maxBytes: 4, noSecrets: false }));
    const outside = await runGate(
      claude("Write", { file_path: "README.md", content: "x" }, repo.root),
      { ...opts(), profilePath: prof },
    );
    expect(outside.code).toBe("path.allow");
    const big = await runGate(
      claude("Write", { file_path: "src/a.ts", content: "12345" }, repo.root),
      { ...opts(), profilePath: prof },
    );
    expect(big.code).toBe("content.maxBytes");
  });

  it("no cwd in payload → --root, then the cwd fallback", async () => {
    const payload = JSON.stringify({ tool_name: "Write", tool_input: { file_path: ".env" } });
    const viaRoot = await runGate(payload, { ...opts(), root: repo.root });
    expect(viaRoot.code).toBe("path.deny");
    const viaCwd = await runGate(payload, { ...opts(), cwdFallback: () => repo.root });
    expect(viaCwd.code).toBe("path.deny");
  });

  it("gateMain: requires --stdin; reads the payload from the given stream or a pre-read payload", async () => {
    const noStdin = await gateMain([]);
    expect(noStdin.exitCode).toBe(GATE_EXIT_DENY);
    const stream = Readable.from([claude("Write", { file_path: ".env", content: "" }, repo.root)]);
    const r = await gateMain(["--stdin"], { stdin: stream, home: home.root });
    expect(r.code).toBe("path.deny");
    expect(r.exitCode).toBe(0);
    const text = claude("Write", { file_path: ".env", content: "" }, repo.root);
    const pre = await gateMain(["--stdin", "--deny-exit", "2"], {
      read: { text, timedOut: false, tooLarge: false },
      home: home.root,
    });
    expect(pre.code).toBe("path.deny");
    expect(pre.exitCode).toBe(GATE_EXIT_DENY);
    const bad = await gateMain(["--stdin", "--deny-exit", "1"], {
      read: { text, timedOut: false, tooLarge: false },
    });
    expect(bad.exitCode).toBe(GATE_EXIT_DENY);
    expect(bad.reason).toMatch(/--deny-exit/);
  });

  it("readStdin: times out and caps size; oversize stdin is a deny (fail-closed) with a warn", async () => {
    const never = new Readable({ read() {} });
    const t = await readStdin(never, { timeoutMs: 20 });
    expect(t).toStrictEqual({ text: undefined, timedOut: true, tooLarge: false, bytes: 0 });
    const big = Readable.from([Buffer.alloc(64), Buffer.alloc(64)]);
    const s = await readStdin(big, { maxBytes: 100 });
    expect(s.tooLarge).toBe(true);
    const r = await gateMain(["--stdin"], {
      stdin: Readable.from([Buffer.alloc(GATE_STDIN_MAX_PLUS_ONE)]),
      home: home.root,
    });
    expect(r.decision).toBe("deny");
    expect(r.code).toBe("ERR_INTERNAL");
    expect(r.stderr[0]).toMatch(/exceeded/);
    const open = await gateMain(["--stdin", "--fail-open"], {
      stdin: Readable.from([Buffer.alloc(GATE_STDIN_MAX_PLUS_ONE)]),
      home: home.root,
    });
    expect(open.decision).toBe("allow");
  });
});

const GATE_STDIN_MAX_PLUS_ONE = 4 * 1024 * 1024 + 1;

function git(cwd: string, ...args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile("git", ["-c", "core.hooksPath=", ...args], { cwd }, (err) =>
      err === null ? resolve() : reject(err),
    );
  });
}

/** The exact on-disk layout `git worktree add` produces (gitdir back-link + commondir). */
async function fakeWorktree(main: string, wt: string, name: string): Promise<void> {
  const admin = join(main, ".git", "worktrees", name);
  await mkdir(admin, { recursive: true });
  await mkdir(wt, { recursive: true });
  await writeFile(join(wt, ".git"), `gitdir: ${admin}\n`);
  await writeFile(join(admin, "gitdir"), `${join(wt, ".git")}\n`);
  await writeFile(join(admin, "commondir"), "../..\n");
}

describe("gate: sibling worktrees of the same repository (D-35)", () => {
  let base: Awaited<ReturnType<typeof tmpRepo>>;
  let home: Awaited<ReturnType<typeof tmpRepo>>;
  let main: string;
  let wt: string;
  let other: string;
  beforeEach(async () => {
    base = await tmpRepo("axiom-gate-wt-");
    home = await tmpRepo("axiom-gate-home-");
    main = join(base.root, "main");
    wt = join(base.root, "wt", "task-1");
    other = join(base.root, "other");
    await mkdir(join(main, ".git"), { recursive: true });
    await mkdir(join(other, ".git"), { recursive: true });
    await fakeWorktree(main, wt, "task-1");
  });
  afterEach(async () => {
    await base.cleanup();
    await home.cleanup();
  });

  it("gitCommonDir: main and its worktree share it; another repo does not", async () => {
    const a = await gitCommonDir(main);
    const b = await gitCommonDir(wt);
    const c = await gitCommonDir(other);
    expect(a).toBeDefined();
    expect(b?.toLowerCase()).toBe(a?.toLowerCase());
    expect(c?.toLowerCase()).not.toBe(a?.toLowerCase());
  });

  it("gitCommonDir agrees with a worktree made by real git", async () => {
    const real = join(base.root, "real");
    const realWt = join(base.root, "real-wt");
    await mkdir(real, { recursive: true });
    await git(real, "init", "-q");
    await git(
      real,
      "-c",
      "user.email=t@t",
      "-c",
      "user.name=t",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "i",
    );
    await git(real, "worktree", "add", "-q", "--detach", realWt);
    const a = await gitCommonDir(real);
    expect(a).toBeDefined();
    expect((await gitCommonDir(realWt))?.toLowerCase()).toBe(a?.toLowerCase());
  }, 120_000);

  it("a write in a sibling worktree is allowed; its protected paths still deny", async () => {
    const ok = await runGate(
      claude("Write", { file_path: join(wt, "src", "a.ts"), content: "x" }, main),
      { home: home.root },
    );
    expect(ok.decision).toBe("allow");
    const env = await runGate(
      claude("Write", { file_path: join(wt, ".env"), content: "x" }, main),
      { home: home.root },
    );
    expect(env.decision).toBe("deny");
    expect(env.code).toBe("path.deny");
    expect(env.path).toBe(".env");
  });

  it("the worktree's own gate profile applies to its targets", async () => {
    await mkdir(join(wt, ".axiom"), { recursive: true });
    await writeFile(join(wt, ".axiom", "gate-profile.json"), '{"deny":["src/**"]}');
    const r = await runGate(
      claude("Write", { file_path: join(wt, "src", "a.ts"), content: "x" }, main),
      { home: home.root },
    );
    expect(r.code).toBe("path.deny");
  });

  it("another repository, or a forged .git file naming our worktree, stays ERR_CONTAINMENT", async () => {
    const r = await runGate(
      claude("Write", { file_path: join(other, "a.ts"), content: "x" }, main),
      { home: home.root },
    );
    expect(r.code).toBe("ERR_CONTAINMENT");
    const forged = join(base.root, "forged");
    await mkdir(forged, { recursive: true });
    await writeFile(join(forged, ".git"), `gitdir: ${join(main, ".git", "worktrees", "task-1")}\n`);
    const f = await runGate(
      claude("Write", { file_path: join(forged, "a.ts"), content: "x" }, main),
      { home: home.root },
    );
    expect(f.code).toBe("ERR_CONTAINMENT");
  });
});

describe("gate: fast path exactness", () => {
  it.each([
    ["Read", true],
    ["read_file", true],
    ["grep_search", true],
    ["create_directory", false],
    ["Write", false],
    ["create_file", false],
    ["apply_patch", false],
    ["multi_replace_string_in_file", false],
    ["Bash", false],
    ["run_in_terminal", false],
    ["Delete", false],
    ["delete_file", false],
    ["replace", false],
    ["write_file", false],
    ["run_shell_command", false],
    ["write_to_file", false],
    ["replace_in_file", false],
    ["search_replace", false],
  ])("fastAllow(%s) = %s", (tool, expected) => {
    expect(fastAllow(JSON.stringify({ tool_name: tool, tool_input: {} }))).toBe(expected);
  });

  it("never short-circuits a payload the full gate must judge", () => {
    expect(fastAllow(undefined)).toBe(false);
    expect(fastAllow("")).toBe(false);
    expect(fastAllow("{oops")).toBe(false);
    expect(fastAllow("[]")).toBe(false);
    expect(fastAllow('{"tool_input":{}}')).toBe(false);
  });

  it("agrees with runGate: fastAllow ⇒ runGate allows with toolClass other", async () => {
    const tools = ["Read", "Glob", "view_image", "list_dir", "fetch_webpage", "Write", "Bash"];
    for (const tool of tools) {
      const text = JSON.stringify({ tool_name: tool, tool_input: {}, cwd: "/no/such/dir" });
      if (!fastAllow(text)) continue;
      const r = await runGate(text);
      expect(r.decision).toBe("allow");
      expect(r.toolClass).toBe("other");
    }
  });
});

describe("gate: latency", () => {
  let repo: Awaited<ReturnType<typeof tmpRepo>>;
  let home: Awaited<ReturnType<typeof tmpRepo>>;
  beforeEach(async () => {
    repo = await tmpRepo("axiom-gate-lat-");
    home = await tmpRepo("axiom-gate-home-");
    await mkdir(join(repo.root, "src", "deep", "er"), { recursive: true });
  });
  afterEach(async () => {
    await repo.cleanup();
    await home.cleanup();
  });

  it(LATENCY_TEST_NAME, async () => {
    const cases: { text: string; expect: "allow" | "deny" }[] = [];
    for (let i = 0; i < 200; i++) {
      switch (i % 4) {
        case 0:
          cases.push({
            text: claude(
              "Write",
              { file_path: `src/deep/er/f${i}.ts`, content: "x".repeat(2000) },
              repo.root,
            ),
            expect: "allow",
          });
          break;
        case 1:
          cases.push({
            text: claude("Edit", { file_path: ".env", new_string: "" }, repo.root),
            expect: "deny",
          });
          break;
        case 2:
          cases.push({
            text: copilot("create_file", { filePath: `src/s${i}.ts`, content: AWS_KEY }, repo.root),
            expect: "deny",
          });
          break;
        default:
          cases.push({ text: claude("Read", { file_path: "x" }, repo.root), expect: "allow" });
      }
    }
    const samples: number[] = [];
    for (const c of cases) {
      const t0 = performance.now();
      const r = await runGate(c.text, { home: home.root });
      samples.push(performance.now() - t0);
      expect(r.decision).toBe(c.expect);
    }
    const sorted = [...samples].sort((a, b) => a - b);
    const p95 = sorted[Math.floor(sorted.length * 0.95)] ?? 0;
    const p50 = sorted[Math.floor(sorted.length * 0.5)] ?? 0;
    // Reported in every case, including when the budget below is not judged.
    console.error(`gate in-process latency: p50 ${p50.toFixed(2)} ms, p95 ${p95.toFixed(2)} ms`);
    console.error(`bare node p50 ${NODE_START_MS.toFixed(0)} ms`);
    // Timing is asserted locally only; CI runners are too noisy for a hard bound, and so is a
    // loaded box. Like scripts/check-gate-latency.mjs the budget is then NOT JUDGED — reported,
    // never a silent pass, and never deleted.
    if (process.env.CI === undefined && !LOADED_BOX) expect(p95).toBeLessThan(120);
    if (process.env.CI === undefined && LOADED_BOX) {
      console.error(
        `NOT JUDGED: machine under load (bare node p50 ${NODE_START_MS.toFixed(0)} ms > ${LOADED_BASELINE_MS} ms to start)`,
      );
    }
    expect(samples.length).toBe(200);
  });
});

describe.skipIf(!hasDist)("gate: dist/cli.js end-to-end", () => {
  let repo: Awaited<ReturnType<typeof tmpRepo>>;
  let home: Awaited<ReturnType<typeof tmpRepo>>;
  beforeEach(async () => {
    repo = await tmpRepo("axiom-gate-e2e-");
    home = await tmpRepo("axiom-gate-home-");
    await mkdir(join(repo.root, "src"), { recursive: true });
  });
  afterEach(async () => {
    await repo.cleanup();
    await home.cleanup();
  });

  interface Run {
    code: number;
    stdout: string;
    stderr: string;
  }
  function run(args: string[], stdin: string): Promise<Run> {
    return new Promise((resolve) => {
      const child = execFile(
        process.execPath,
        [CLI, "gate", "--stdin", ...args],
        {
          cwd: repo.root,
          maxBuffer: 8 * 1024 * 1024,
          // The real ~/.axiom/gate-profile.json must not leak into the binary under test.
          env: { ...process.env, HOME: home.root, USERPROFILE: home.root },
        },
        (err, stdout, stderr) => {
          const code = err === null ? 0 : ((err as { code?: number }).code ?? -1);
          resolve({ code, stdout, stderr });
        },
      );
      child.stdin?.end(stdin);
    });
  }

  it("allowed Write → exit 0, no deny on stdout (a steer hint may be printed)", async () => {
    const r = await run([], claude("Write", { file_path: "src/a.ts", content: "ok" }, repo.root));
    expect(r.code).toBe(0);
    expect(r.stdout).not.toContain("deny");
  });

  it("Write to .git/config → exit 0, deny JSON on stdout, reason on stderr (D-35)", async () => {
    const r = await run([], claude("Write", { file_path: ".git/config", content: "" }, repo.root));
    expect(r.code).toBe(0);
    const json = JSON.parse(r.stdout) as {
      hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string };
    };
    expect(json.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(json.hookSpecificOutput.permissionDecisionReason).toContain("path.deny");
    expect(r.stderr).toMatch(/^AXIOM GATE DENY path\.deny/m);
    const hard = await run(
      ["--deny-exit", "2"],
      claude("Write", { file_path: ".git/config", content: "" }, repo.root),
    );
    expect(hard.code).toBe(2);
  });

  it("malformed payload → deny JSON (fail-closed); --fail-open → allow + warn", async () => {
    const closed = await run([], "{oops");
    expect(closed.code).toBe(0);
    expect(closed.stderr).toMatch(/AXIOM GATE DENY ERR_INTERNAL/);
    const json = JSON.parse(closed.stdout) as {
      permissionDecision: string;
      axiom: { verdict: string };
    };
    expect(json.permissionDecision).toBe("deny");
    expect(json.axiom.verdict).toBe("deny");
    const open = await run(["--fail-open"], "{oops");
    expect(open.code).toBe(0);
    expect(open.stdout).toBe("");
    expect(open.stderr).toMatch(/AXIOM GATE WARN/);
  });

  it("Bash echo > .env → deny (shell scan) through the real binary", async () => {
    const r = await run([], claude("Bash", { command: "echo x > .env" }, repo.root));
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('"permissionDecision":"deny"');
    expect(r.stderr).toMatch(/path\.deny/);
  });

  it("read-only tool → fast path: exit 0, no output", async () => {
    const r = await run([], claude("Read", { file_path: "x" }, repo.root));
    expect(r.code).toBe(0);
    expect(r.stdout).toBe("");
    expect(r.stderr).toBe("");
  });

  it("dist/gate-lazy.js does not pull in the MCP SDK", async () => {
    const { readFile } = await import("node:fs/promises");
    const src = await readFile(join(here, "..", "dist", "gate-lazy.js"), "utf8");
    expect(src).not.toMatch(/modelcontextprotocol|StdioServerTransport|McpServer/);
  });
});

describe("gate: harness payload shapes (Phase 8)", () => {
  let repo: Awaited<ReturnType<typeof tmpRepo>>;
  let home: Awaited<ReturnType<typeof tmpRepo>>;
  beforeEach(async () => {
    repo = await tmpRepo("axiom-gate-shapes-");
    home = await tmpRepo("axiom-gate-home-");
    await mkdir(join(repo.root, "src"), { recursive: true });
  });
  afterEach(async () => {
    await repo.cleanup();
    await home.cleanup();
  });
  const judge = (payload: unknown) => runGate(JSON.stringify(payload), { home: home.root });

  it("Windsurf pre_write_code: file_path + edits → write target with joined new_string; cwd from tool_info", async () => {
    const payload = {
      agent_action_name: "pre_write_code",
      trajectory_id: "t1",
      tool_info: {
        file_path: join(repo.root, "src", "a.ts"),
        cwd: repo.root,
        edits: [
          { old_string: "a", new_string: "b" },
          { old_string: "c", new_string: "d" },
        ],
      },
    };
    const n = normalizePayload(payload);
    expect(n?.cwd).toBe(repo.root);
    expect(n?.sessionId).toBe("t1");
    expect(n?.harness).toBe("windsurf");
    const ex = n === undefined ? undefined : extractTargets(n);
    expect(ex?.cls).toBe("write");
    expect(ex?.targets[0]?.content).toBe("b\nd");
    const env = await judge({
      ...payload,
      tool_info: {
        file_path: ".env",
        cwd: repo.root,
        edits: [{ old_string: "", new_string: "X" }],
      },
    });
    expect(env.code).toBe("path.deny");
    const secret = await judge({
      ...payload,
      tool_info: { file_path: "src/k.ts", cwd: repo.root, edits: [{ new_string: AWS_KEY }] },
    });
    expect(secret.code).toBe("content.noSecrets.awsKey");
  });

  it("Windsurf pre_run_command / pre_mcp_tool_use / pre_read_code", async () => {
    const run = await judge({
      agent_action_name: "pre_run_command",
      trajectory_id: "t1",
      tool_info: { command_line: "rm -rf .git", cwd: repo.root },
    });
    expect(run.toolClass).toBe("shell");
    // 4.0 (contract 5): a recursive delete of a protected tree answers the BUILT-IN hard code
    // `self.treeDelete`, which is judged independently of the profile and wins over `path.deny`.
    expect(run.code).toBe("self.treeDelete");
    const mcp = normalizePayload({
      agent_action_name: "pre_mcp_tool_use",
      tool_info: { mcp_tool_name: "create_file", mcp_tool_arguments: { path: "src/a.ts" } },
    });
    expect(mcp).toMatchObject({ toolName: "create_file", input: { path: "src/a.ts" } });
    const read = await judge({
      agent_action_name: "pre_read_code",
      tool_info: { file_path: ".env", cwd: repo.root },
    });
    expect(read.decision).toBe("allow");
    expect(read.toolClass).toBe("other");
  });

  it("Cursor preToolUse: Write/Delete/Shell; cwd falls back to workspace_roots[0]", async () => {
    const base = {
      hook_event_name: "preToolUse",
      conversation_id: "c1",
      workspace_roots: [repo.root],
    };
    const n = normalizePayload({ ...base, tool_name: "Write", tool_input: { file_path: "a" } });
    expect(n?.cwd).toBe(repo.root);
    expect(n?.sessionId).toBe("c1");
    expect(n?.harness).toBe("cursor");
    const w = await judge({
      ...base,
      tool_name: "Write",
      tool_input: { file_path: ".env", content: "" },
    });
    expect(w.code).toBe("path.deny");
    const del = await judge({
      ...base,
      tool_name: "Delete",
      tool_input: { file_path: "pnpm-lock.yaml" },
    });
    expect(del.toolClass).toBe("write");
    expect(del.code).toBe("path.deny");
    const delTargets = extractTargets({ toolName: "Delete", cwd: undefined, input: { path: "x" } });
    expect(delTargets.targets).toStrictEqual([{ rawPath: "x", op: "delete", content: undefined }]);
    const noPath = await judge({ ...base, tool_name: "Delete", tool_input: {} });
    expect(noPath.code).toBe("ERR_UNSUPPORTED_OP");
    const sh = await judge({
      ...base,
      tool_name: "Shell",
      tool_input: { command: "echo x > .env" },
    });
    expect(sh.code).toBe("path.deny");
  });

  it("Cursor beforeShellExecution {command, cwd} → shell tool 'Shell'", async () => {
    const p = { hook_event_name: "beforeShellExecution", command: "tee .env", cwd: repo.root };
    expect(normalizePayload(p)).toMatchObject({
      toolName: "Shell",
      input: { command: "tee .env" },
    });
    const r = await judge(p);
    expect(r.toolClass).toBe("shell");
    expect(r.code).toBe("path.deny");
  });

  it("Codex apply_patch: command = raw V4A string or array whose last element is the patch; Bash argv arrays", async () => {
    const patch = "*** Begin Patch\n*** Add File: .env\n+X=1\n*** End Patch";
    const asString = await judge({
      session_id: "s",
      cwd: repo.root,
      tool_name: "apply_patch",
      tool_input: { command: patch },
    });
    expect(asString.code).toBe("path.deny");
    const asArray = await judge({
      session_id: "s",
      cwd: repo.root,
      tool_name: "apply_patch",
      tool_input: { command: ["apply_patch", patch] },
    });
    expect(asArray.code).toBe("path.deny");
    const bash = await judge({
      session_id: "s",
      cwd: repo.root,
      tool_name: "Bash",
      tool_input: { command: ["rm", "-rf", ".git"] },
    });
    // 4.0 (contract 5): the built-in hard `self.treeDelete`, not the profile's `path.deny`.
    expect(bash.code).toBe("self.treeDelete");
  });

  it("Gemini CLI: write_file, replace (now write-class) and run_shell_command", async () => {
    const g = (tool: string, input: Record<string, unknown>) =>
      judge({
        session_id: "g",
        cwd: repo.root,
        hook_event_name: "BeforeTool",
        tool_name: tool,
        tool_input: input,
      });
    expect((await g("write_file", { file_path: ".env", content: "" })).code).toBe("path.deny");
    const rep = await g("replace", { file_path: "src/a.ts", old_string: "a", new_string: AWS_KEY });
    expect(rep.toolClass).toBe("write");
    expect(rep.code).toBe("content.noSecrets.awsKey");
    expect((await g("run_shell_command", { command: "echo > .env" })).code).toBe("path.deny");
  });

  it("Junie: Claude-like Write/Edit/Bash", async () => {
    const j = (tool: string, input: Record<string, unknown>) =>
      judge({ session_id: "j", cwd: repo.root, tool_name: tool, tool_input: input });
    expect((await j("Write", { file_path: ".env", content: "" })).code).toBe("path.deny");
    expect((await j("Edit", { file_path: "src/a.ts", new_string: "ok" })).decision).toBe("allow");
    expect((await j("Bash", { command: "rm .env" })).code).toBe("path.deny");
  });

  it("Cline: preToolUse {toolName, parameters} with JSON-stringified values; cwd = workspaceRoots[0]; session = taskId", async () => {
    const cline = (toolName: string, parameters: Record<string, unknown>) => ({
      clineVersion: "3.40.0",
      hookName: "PreToolUse",
      taskId: "task-9",
      workspaceRoots: [repo.root],
      preToolUse: { toolName, parameters },
    });
    const n = normalizePayload(cline("write_to_file", { path: '"src/a.ts"', content: "123" }));
    expect(n).toMatchObject({
      toolName: "write_to_file",
      cwd: repo.root,
      sessionId: "task-9",
      harness: "cline",
      input: { path: "src/a.ts", content: "123" },
    });
    expect((await judge(cline("write_to_file", { path: ".env", content: "x" }))).code).toBe(
      "path.deny",
    );
    const diff = `<<<<<<< SEARCH\na\n=======\n${AWS_KEY}\n>>>>>>> REPLACE`;
    const rep = await judge(cline("replace_in_file", { path: "src/a.ts", diff }));
    expect(rep.code).toBe("content.noSecrets.awsKey");
    // 4.0 (contract 5): the built-in hard code for a protected tree delete.
    expect((await judge(cline("execute_command", { command: "rm -rf .git" }))).code).toBe(
      "self.treeDelete",
    );
  });
});

describe("gate: --format output contracts (Phase 8)", () => {
  let repo: Awaited<ReturnType<typeof tmpRepo>>;
  let home: Awaited<ReturnType<typeof tmpRepo>>;
  beforeEach(async () => {
    repo = await tmpRepo("axiom-gate-fmt-");
    home = await tmpRepo("axiom-gate-home-");
    await mkdir(join(repo.root, "src"), { recursive: true });
  });
  afterEach(async () => {
    await repo.cleanup();
    await home.cleanup();
  });
  const envWrite = () => claude("Write", { file_path: ".env", content: "" }, repo.root);
  const read = (text: string) => ({ text, timedOut: false, tooLarge: false });

  it("formatFromArgv / allowStdout", () => {
    expect(formatFromArgv(["--stdin", "--format", "cursor"])).toBe("cursor");
    expect(formatFromArgv(["--format=cline"])).toBe("cline");
    expect(formatFromArgv(["--format", "nope"])).toBe("auto");
    expect(formatFromArgv(["--format"])).toBe("auto");
    expect(formatFromArgv([])).toBe("auto");
    expect(allowStdout("cursor")).toBe('{"permission":"allow"}');
    for (const f of GATE_FORMATS) if (f !== "cursor") expect(allowStdout(f)).toBeUndefined();
  });

  it.each<[GateFormat, number, unknown]>([
    [
      "codex",
      0,
      { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny" } },
    ],
    ["cursor", 0, { permission: "deny" }],
    ["gemini", 0, { decision: "deny" }],
    ["junie", 0, { decision: "deny" }],
    ["cline", 0, { cancel: true }],
  ])("deny in %s format → exit %i, its own document only", async (format, exit, shape) => {
    const r = await runGate(envWrite(), { home: home.root, format });
    expect(r.code).toBe("path.deny");
    expect(r.exitCode).toBe(exit);
    const doc = JSON.parse(r.stdout ?? "{}") as Record<string, unknown>;
    expect(doc).toMatchObject(shape as Record<string, unknown>);
    expect(doc.axiom).toBeUndefined();
    expect(doc.permissionDecision).toBeUndefined();
    expect(r.stderr[0]).toMatch(/^AXIOM GATE DENY path\.deny/);
  });

  it("deny reason is the AXIOM GATE DENY line in every JSON format", async () => {
    const c = JSON.parse(
      (await runGate(envWrite(), { home: home.root, format: "cursor" })).stdout ?? "{}",
    ) as Record<string, string>;
    expect(c.user_message).toMatch(/^AXIOM GATE DENY path\.deny/);
    expect(c.agent_message).toBe(c.user_message);
    const l = JSON.parse(
      (await runGate(envWrite(), { home: home.root, format: "cline" })).stdout ?? "{}",
    ) as Record<string, string>;
    expect(l.errorMessage).toMatch(/^AXIOM GATE DENY path\.deny/);
  });

  it("deny in claude format → hookSpecificOutput only (Claude validates the document)", async () => {
    const r = await runGate(envWrite(), { home: home.root, format: "claude" });
    expect(r.exitCode).toBe(0);
    const doc = JSON.parse(r.stdout ?? "{}") as Record<string, unknown>;
    expect(Object.keys(doc)).toStrictEqual(["hookSpecificOutput"]);
    expect(doc.hookSpecificOutput).toMatchObject({ permissionDecision: "deny" });
  });

  it.each<GateFormat>(["auto", "copilot", "vscode"])(
    "deny in %s format → combined document with the axiom block",
    async (format) => {
      const r = await runGate(envWrite(), { home: home.root, format });
      expect(r.exitCode).toBe(0);
      const doc = JSON.parse(r.stdout ?? "{}") as {
        permissionDecision: string;
        axiom: { code: string };
      };
      expect(doc.permissionDecision).toBe("deny");
      expect(doc.axiom.code).toBe("path.deny");
    },
  );

  it("windsurf deny → no stdout, exit 2; --deny-exit 2 overrides any format's exit (stdout kept)", async () => {
    const w = await runGate(envWrite(), { home: home.root, format: "windsurf" });
    expect(w.decision).toBe("deny");
    expect(w.exitCode).toBe(GATE_EXIT_DENY);
    expect(w.stdout).toBeUndefined();
    const g = await runGate(envWrite(), { home: home.root, format: "gemini", denyExit: 2 });
    expect(g.exitCode).toBe(GATE_EXIT_DENY);
    expect(g.stdout).toContain('"decision":"deny"');
  });

  it("cursor allow → explicit {permission: allow}, also for read-only tools", async () => {
    const r = await runGate(claude("Read", { file_path: "x" }, repo.root), {
      home: home.root,
      format: "cursor",
    });
    expect(r.decision).toBe("allow");
    expect(r.stdout).toBe('{"permission":"allow"}');
  });

  it("hint per format: cursor agent_message, cline contextModification, windsurf/gemini none", () => {
    expect(JSON.parse(allowDocument("cursor", "h") ?? "{}")).toStrictEqual({
      permission: "allow",
      agent_message: "h",
    });
    expect(JSON.parse(allowDocument("cline", "h") ?? "{}")).toStrictEqual({
      cancel: false,
      contextModification: "h",
    });
    expect(JSON.parse(allowDocument("codex", "h") ?? "{}")).toStrictEqual({
      hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: "h" },
    });
    expect(allowDocument("windsurf", "h")).toBeUndefined();
    expect(allowDocument("gemini", "h")).toBeUndefined();
  });

  it("gateMain: --format parsed; invalid value is a usage error; cline usage errors print a cancel document", async () => {
    const io = { read: read(envWrite()), home: home.root };
    const ok = await gateMain(["--stdin", "--format", "gemini"], io);
    expect(JSON.parse(ok.stdout ?? "{}")).toMatchObject({ decision: "deny" });
    const bad = await gateMain(["--stdin", "--format", "nope"], io);
    expect(bad.exitCode).toBe(GATE_EXIT_DENY);
    expect(bad.stdout).toBeUndefined();
    const noStdin = await gateMain(["--format=cline"], io);
    expect(noStdin.exitCode).toBe(GATE_EXIT_DENY);
    expect(JSON.parse(noStdin.stdout ?? "{}")).toMatchObject({ cancel: true });
    const unknownFlag = await gateMain(["--stdin", "--format", "cline", "--bogus"], io);
    expect(JSON.parse(unknownFlag.stdout ?? "{}")).toMatchObject({ cancel: true });
    const badExit = await gateMain(["--stdin", "--format", "cline", "--deny-exit", "7"], io);
    expect(JSON.parse(badExit.stdout ?? "{}")).toMatchObject({ cancel: true });
  });
});

describe("gate: steering and decision journal (Phase 8)", () => {
  let repo: Awaited<ReturnType<typeof tmpRepo>>;
  let home: Awaited<ReturnType<typeof tmpRepo>>;
  beforeEach(async () => {
    repo = await tmpRepo("axiom-gate-steer-");
    home = await tmpRepo("axiom-gate-home-");
    await mkdir(join(repo.root, "src", "core"), { recursive: true });
  });
  afterEach(async () => {
    await repo.cleanup();
    await home.cleanup();
  });
  const profile = async (doc: Record<string, unknown>) => {
    await mkdir(join(repo.root, ".axiom"), { recursive: true });
    await writeFile(join(repo.root, ".axiom", "gate-profile.json"), JSON.stringify(doc));
  };
  const write = (file: string, session = "s1") =>
    JSON.stringify({
      session_id: session,
      cwd: repo.root,
      tool_name: "Write",
      tool_input: { file_path: file, content: "ok" },
    });

  it("steer require: a write matching steerGlobs → deny steer.requireApply; others allowed with a hint", async () => {
    await profile({ deny: [".env"], steer: "require", steerGlobs: ["src/core/**"] });
    const d = await runGate(write("src/core/a.ts"), { home: home.root });
    expect(d.code).toBe(STEER_REQUIRE_CODE);
    expect(d.path).toBe("src/core/a.ts");
    const a = await runGate(write("src/b.ts"), { home: home.root });
    expect(a.decision).toBe("allow");
    expect(a.hint).toBe(GATE_STEER_HINT);
  });

  it("hint: once per session (marker file), none without a session id, none for shell tools", async () => {
    await profile({ steer: "hint" });
    expect((await runGate(write("src/a.ts", "A"), { home: home.root })).hint).toBe(GATE_STEER_HINT);
    expect((await runGate(write("src/a.ts", "A"), { home: home.root })).hint).toBeUndefined();
    expect((await runGate(write("src/a.ts", "B"), { home: home.root })).hint).toBe(GATE_STEER_HINT);
    expect(await readdir(join(repo.root, ".axiom", "hints"))).toHaveLength(2);
    const noSession = JSON.stringify({
      cwd: repo.root,
      tool_name: "Write",
      tool_input: { file_path: "x.ts" },
    });
    expect((await runGate(noSession, { home: home.root })).hint).toBeUndefined();
    const shell = claude("Bash", { command: "echo x > out.txt" }, repo.root).replace('"s1"', '"C"');
    expect((await runGate(shell, { home: home.root })).hint).toBeUndefined();
  });

  it("hint: fs error never denies; steer off and windsurf/gemini emit nothing", async () => {
    await profile({ steer: "hint" });
    await writeFile(join(repo.root, ".axiom", "hints"), "not a dir");
    const r = await runGate(write("src/a.ts"), { home: home.root });
    expect(r.decision).toBe("allow");
    expect(r.hint).toBeUndefined();
    await rm(join(repo.root, ".axiom", "hints"));
    expect(
      (await runGate(write("src/a.ts"), { home: home.root, format: "gemini" })).stdout,
    ).toBeUndefined();
    await profile({ steer: "off" });
    const off = await runGate(write("src/a.ts", "Z"), { home: home.root });
    expect(off.hint).toBeUndefined();
    expect(off.stdout).toBeUndefined();
  });

  it("record: one line per judged write/shell call (allow and deny), none for other tools", async () => {
    await profile({ deny: [".env"], record: true });
    await runGate(write("src/a.ts"), { home: home.root });
    await runGate(write(".env"), { home: home.root, format: "cursor" });
    await runGate(claude("Read", { file_path: "x" }, repo.root), { home: home.root });
    await runGate(claude("Bash", { command: "echo x > out.txt" }, repo.root), { home: home.root });
    const recs = await readDecisions(repo.root);
    expect(recs.map((r) => r.decision)).toStrictEqual(["allow", "deny", "allow"]);
    expect(recs.map((r) => r.tool)).toStrictEqual(["Write", "Write", "Bash"]);
    expect(recs[0]?.paths).toStrictEqual(["src/a.ts"]);
    expect(recs[0]?.agent_id).toBe("unknown:s1");
    expect(recs[1]?.agent_id).toBe("cursor:s1");
    expect(recs[1]?.code).toBe("path.deny");
    expect(recs[0]?.args_hash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(recs[0]?.args_state).toBe("recorded");
    expect(recs[0]?.profile).toMatch(/gate-profile\.json$/);
  });

  it("record: false (default) writes no journal", async () => {
    await profile({ deny: [".env"] });
    await runGate(write(".env"), { home: home.root });
    expect(await readDecisions(repo.root)).toStrictEqual([]);
  });
});

describe("gate: ask globs (human confirms instead of a deny)", () => {
  let repo: Awaited<ReturnType<typeof tmpRepo>>;
  let home: Awaited<ReturnType<typeof tmpRepo>>;
  beforeEach(async () => {
    repo = await tmpRepo("axiom-gate-ask-");
    home = await tmpRepo("axiom-gate-home-");
    await mkdir(join(repo.root, ".github", "workflows"), { recursive: true });
  });
  afterEach(async () => {
    await repo.cleanup();
    await home.cleanup();
  });
  const profile = async (doc: Record<string, unknown>) => {
    await mkdir(join(repo.root, ".axiom"), { recursive: true });
    await writeFile(join(repo.root, ".axiom", "gate-profile.json"), JSON.stringify(doc));
  };
  const write = (file: string, content = "name: ci") =>
    claude("Write", { file_path: file, content }, repo.root);
  const wf = ".github/workflows/x.yml";

  it("schema: accepts `ask`, defaults it to [], strips unknown keys", () => {
    expect(GateProfileSchema.parse({ ask: [".github/**"] }).ask).toStrictEqual([".github/**"]);
    expect(GateProfileSchema.parse({}).ask).toStrictEqual([]);
    expect(GateProfileSchema.safeParse({ ask: [""] }).success).toBe(false);
    expect(GateProfileSchema.parse({ ask: [".github/**"], asks: [] })).not.toHaveProperty("asks");
  });

  it.each(["vscode", "copilot", "claude", "auto"] as const)(
    "ask path → permissionDecision ask (%s)",
    async (format) => {
      await profile({ deny: [], ask: [".github/**"] });
      const r = await runGate(write(wf), { home: home.root, format });
      expect(r.code).toBe(PATH_ASK_CODE);
      expect(r.verdict).toBe("ask");
      expect(r.path).toBe(wf);
      expect(r.exitCode).toBe(GATE_DENY_EXIT_DEFAULT);
      const doc = JSON.parse(r.stdout ?? "{}");
      expect(doc.hookSpecificOutput.permissionDecision).toBe("ask");
      expect(doc.hookSpecificOutput.permissionDecisionReason).toContain("AXIOM GATE ASK path.ask");
      if (format !== "claude") {
        expect(doc.permissionDecision).toBe("ask");
        expect(doc.axiom.verdict).toBe("ask");
      }
    },
  );

  it("non-ask formats get a plain deny (fail-closed)", async () => {
    await profile({ deny: [], ask: [".github/**"] });
    const codex = await runGate(write(wf), { home: home.root, format: "codex" });
    expect(codex.verdict).toBe("deny");
    expect(JSON.parse(codex.stdout ?? "{}").hookSpecificOutput.permissionDecision).toBe("deny");
    const cursor = await runGate(write(wf), { home: home.root, format: "cursor" });
    expect(JSON.parse(cursor.stdout ?? "{}")).toMatchObject({ permission: "deny" });
    const gemini = await runGate(write(wf), { home: home.root, format: "gemini" });
    expect(JSON.parse(gemini.stdout ?? "{}")).toMatchObject({ decision: "deny" });
  });

  it("deny wins over ask; a secret in an ask path is denied; other paths allowed", async () => {
    await profile({ deny: [".github/workflows/**"], ask: [".github/**"] });
    const both = await runGate(write(wf), { home: home.root, format: "vscode" });
    expect(both.code).toBe("path.deny");
    expect(both.verdict).toBe("deny");
    expect(JSON.parse(both.stdout ?? "{}").permissionDecision).toBe("deny");

    await profile({ deny: [], ask: [".github/**"] });
    const secret = await runGate(write(".github/dependabot.yml", `key: ${AWS_KEY}`), {
      home: home.root,
      format: "vscode",
    });
    expect(secret.code).toMatch(/^content\.noSecrets\./);
    expect(secret.verdict).toBe("deny");

    const other = await runGate(write("src/a.ts"), { home: home.root, format: "vscode" });
    expect(other.decision).toBe("allow");
    expect(other.stdout).toBeUndefined();
  });

  it("shell operands: an ask-glob operand → ask; a deny-glob operand among them → deny", async () => {
    await profile({ deny: [".env"], ask: [".github/**"] });
    const sh = (command: string) => claude("Bash", { command }, repo.root);
    const asked = await runGate(sh(`echo x > ${wf}`), { home: home.root, format: "claude" });
    expect(asked.code).toBe(PATH_ASK_CODE);
    expect(asked.verdict).toBe("ask");
    const mixed = await runGate(sh(`rm ${wf} .env`), { home: home.root, format: "claude" });
    expect(mixed.code).toBe("path.deny");
    expect(mixed.verdict).toBe("deny");
    const plain = await runGate(sh("echo x > out.txt"), { home: home.root, format: "claude" });
    expect(plain.decision).toBe("allow");
  });

  it("record and shadow journal the ask verdict as `ask`", async () => {
    await profile({ deny: [], ask: [".github/**"], record: true });
    await runGate(write(wf), { home: home.root, format: "vscode" });
    await runGate(write(wf), { home: home.root, format: "cursor" });
    let recs = await readDecisions(repo.root);
    expect(recs.map((r) => r.decision)).toStrictEqual(["ask", "deny"]);
    expect(recs[0]?.code).toBe(PATH_ASK_CODE);
    expect(recs[0]?.paths).toStrictEqual([wf]);

    await rm(join(repo.root, ".axiom", "decisions.jsonl"));
    await profile({ deny: [], ask: [".github/**"], shadow: true });
    const r = await runGate(write(wf), { home: home.root, format: "vscode" });
    expect(r.verdict).toBe("ask");
    recs = await readDecisions(repo.root);
    expect(recs.map((x) => x.decision)).toStrictEqual(["ask"]);
    expect(recs[0]?.shadow).toBe(true);
  });
});
