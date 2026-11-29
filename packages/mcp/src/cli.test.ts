import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { makePlan, tmpRepo } from "./test-helpers.js";
import { TOOL_DEFS } from "./tools.js";

const execFileP = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(here, "..", "dist", "cli.js");
const hasDist = existsSync(CLI);
/** Printable ASCII plus tab/newline/CR only. */
const ASCII = /^[\t\n\r -~]*$/;

/** Private HOME/USERPROFILE so no test reads ~/.axiom (daemon.json, gate profile) of the machine. */
let fakeHome = "";
beforeAll(async () => {
  fakeHome = await mkdtemp(join(tmpdir(), "axiom-cli-home-"));
});
afterAll(async () => {
  if (fakeHome !== "") await rm(fakeHome, { recursive: true, force: true });
});

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

async function run(args: string[], cwd?: string, stdin?: string): Promise<Run> {
  try {
    const env = { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome, AXIOM_GATE_DAEMON: "0" };
    const opts = { maxBuffer: 16 * 1024 * 1024, env, ...(cwd === undefined ? {} : { cwd }) };
    const p = execFileP(process.execPath, [CLI, ...args], opts);
    if (stdin !== undefined) p.child.stdin?.end(stdin);
    const { stdout, stderr } = await p;
    return { code: 0, stdout, stderr };
  } catch (e) {
    const err = e as { code?: number; stdout?: string; stderr?: string };
    return { code: err.code ?? -1, stdout: err.stdout ?? "", stderr: err.stderr ?? "" };
  }
}

describe.skipIf(!hasDist)("cli (dist/cli.js)", () => {
  let repo: Awaited<ReturnType<typeof tmpRepo>>;
  beforeEach(async () => {
    repo = await tmpRepo("axiom-cli-");
  });
  afterEach(async () => {
    await repo.cleanup();
  });

  it("--version prints the package version, exit 0", async () => {
    const pkg = JSON.parse(await readFile(join(here, "..", "package.json"), "utf8")) as {
      version: string;
    };
    const r = await run(["--version"]);
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).toBe(pkg.version);
  });

  it("no verb → help, exit 2; unknown verb → exit 2", async () => {
    expect((await run([])).code).toBe(2);
    expect((await run(["frobnicate"])).code).toBe(2);
    expect((await run(["--help"])).code).toBe(0);
  });

  it("<verb> --help / -h prints usage with exit 0 instead of 'Unknown option'", async () => {
    for (const args of [
      ["init", "--help"],
      ["compile", "-h"],
      ["doctor", "--help"],
      ["serve", "--help"],
      ["gate", "--help"],
    ]) {
      const r = await run(args);
      expect(r.code, args.join(" ")).toBe(0);
      expect(r.stdout, args.join(" ")).toContain("Usage:");
      expect(r.stderr, args.join(" ")).not.toContain("Unknown option");
    }
  });

  it("D-43: --help overview is grouped, <= 40 lines, ASCII; per-command help is only that command", async () => {
    const top = await run(["--help"]);
    expect(top.code).toBe(0);
    expect(top.stdout.trimEnd().split("\n").length).toBeLessThanOrEqual(40);
    expect(top.stdout).toMatch(ASCII);
    for (const g of ["plan", "journal", "keys", "hook", "setup"]) expect(top.stdout).toContain(g);

    const viaNew = await run(["plan", "apply", "--help"]);
    const viaOld = await run(["apply", "--help"]);
    const viaHelp = await run(["help", "plan", "apply"]);
    expect(viaNew.code).toBe(0);
    expect(viaNew.stdout).toMatch(ASCII);
    expect(viaOld.stdout).toBe(viaNew.stdout);
    expect(viaHelp.stdout).toBe(viaNew.stdout);
    expect(viaNew.stdout).toContain("axiom plan apply <bundle.json>");
    expect(viaNew.stdout).toContain("(default: 30000)");
    expect(viaNew.stdout).not.toContain("axiom plan compile");
    expect(viaNew.stdout).not.toContain("axiom gate");

    const group = await run(["keys", "--help"]);
    expect(group.code).toBe(0);
    expect(group.stdout).toContain("axiom keys gen");
    expect(group.stdout).not.toContain("axiom plan");
  });

  it("D-43: usage errors exit 2 with one-line usage + help hint; --json gives ERR_USAGE", async () => {
    const bad = await run(["plan", "apply", "b.json", "--dryrun"]);
    expect(bad.code).toBe(2);
    expect(bad.stderr).toMatch(ASCII);
    const lines = bad.stderr.trimEnd().split("\n");
    expect(lines[0]).toMatch(/^error: unknown option '--dryrun'.*did you mean '--dry-run'/);
    expect(lines[1]).toMatch(/^usage: axiom plan apply <bundle\.json>/);
    expect(lines[2]).toBe("Run 'axiom plan apply --help' for usage, options and examples.");
    expect(lines.length).toBe(3);

    const missing = await run(["compile"]);
    expect(missing.code).toBe(2);
    expect(missing.stderr).toContain("usage: axiom plan compile");

    const j = await run(["plan", "compile", "--json"]);
    expect(j.code).toBe(2);
    const env = JSON.parse(j.stderr) as {
      code: string;
      message: string;
      details: { usage: string; hint: string };
    };
    expect(env.code).toBe("ERR_USAGE");
    expect(env.details.hint).toContain("--help");
    expect(env.details.usage).toMatch(/^axiom plan compile/);
  });

  it("D-43: unknown command suggests a near name (distance <= 2), never a far one", async () => {
    const near = await run(["aply"]);
    expect(near.code).toBe(2);
    expect(near.stderr).toContain("did you mean 'plan apply'");
    const sub = await run(["journal", "lgo"]);
    expect(sub.code).toBe(2);
    expect(sub.stderr).toContain("did you mean 'journal log'");
    const far = await run(["frobnicate"]);
    expect(far.code).toBe(2);
    expect(far.stderr).not.toContain("did you mean");
  });

  it("missing input -> ERR_NOT_FOUND with details.path; malformed JSON -> ERR_INVALID_PLAN with line/column", async () => {
    const gone = join(repo.root, "nope.json");
    for (const args of [
      ["compile", gone],
      ["plan", "verify", gone],
      ["plan", "check", gone, "--root", repo.root],
    ]) {
      const r = await run(args);
      expect(r.code, args.join(" ")).toBe(2);
      const e = JSON.parse(r.stderr) as { code: string; details: { path: string } };
      expect(e.code, args.join(" ")).toBe("ERR_NOT_FOUND");
      expect(e.details.path).toBe(gone);
    }
    const broken = join(repo.root, "broken.json");
    await writeFile(broken, '{\n  "apiVersion": "axiom.dev/v2",\n  "kind": Plan\n}\n');
    const r = await run(["plan", "compile", broken]);
    expect(r.code).toBe(2);
    const e = JSON.parse(r.stderr) as { code: string; details: { line: number; column: number } };
    expect(e.code).toBe("ERR_INVALID_PLAN");
    expect(e.details.line).toBe(3);
    expect(e.details.column).toBeGreaterThan(0);
  });

  it("gate keeps answering through the old verb and the new path (hook contract unchanged)", async () => {
    const stats = await run(["setup", "stats", "--root", repo.root]);
    expect(stats.code, stats.stderr).toBe(0);
    expect(stats.stdout).toMatch(ASCII);
    expect(stats.stdout).toContain("axiom stats - ");
    const payload = JSON.stringify({
      cwd: repo.root,
      tool_name: "Write",
      tool_input: { file_path: join(repo.root, ".env"), content: "X=1" },
    });
    const old = await run(["gate", "--stdin", "--format", "claude"], repo.root, payload);
    const neu = await run(["hook", "gate", "--stdin", "--format", "claude"], repo.root, payload);
    expect(old.code).toBe(neu.code);
    expect(old.stdout).toBe(neu.stdout);
    expect(old.stdout).toContain("deny");
  });

  it("dist/cli.js is self-contained: no workspace or npm imports remain", async () => {
    const text = await readFile(CLI, "utf8");
    const mainText = await readFile(join(here, "..", "dist", "cli-main.js"), "utf8");
    expect(text.startsWith("#!/usr/bin/env node")).toBe(true);
    /** Statement-level imports, single-line or a multi-line named list (`[^'"]` spans newlines). */
    const staticImports = (src: string) =>
      [...src.matchAll(/^import\s+[^'"]*?from\s*["']([^"']+)["']|^import\s+["']([^"']+)["']/gm)]
        .map((m) => m[1] ?? m[2])
        .filter((s): s is string => s !== undefined);
    // ESM bundle: every statement-level import must be a node: builtin or a sibling chunk. (Strings
    // `require("ajv/...")` inside ajv's code generator are template text, not module requests.)
    for (const src of [text, mainText]) {
      const imports = staticImports(src);
      expect(imports.length).toBeGreaterThan(0);
      expect(imports.filter((s) => !s.startsWith("node:") && !s.startsWith("./"))).toEqual([]);
    }
    // The eager bundle must not statically pull a LAZY chunk: the gate engine, the MCP SDK, the
    // .axm parser and the other CLI-only chunks are `import()`-only, so `axiom --version` and the
    // hook fast path never pay for them. A small shared chunk (canon + signing keys) is fine, the
    // same way `cli.js` has always shared the gate fast path; the run below copies every sibling
    // chunk, transitively, and is the proof that the bundle needs no node_modules.
    expect(staticImports(mainText).filter((s) => /^\.\/[a-z-]+-lazy/.test(s))).toEqual([]);
    // Empirical: a copy of the bundle in a directory with no node_modules still runs.
    const alone = join(repo.root, "alone");
    await mkdir(join(alone, "dist"), { recursive: true });
    await writeFile(join(alone, "dist", "cli.js"), text);
    await writeFile(join(alone, "dist", "cli-main.js"), mainText);
    // Both entries may statically import small shared chunks; copy them and theirs, to a fixed point.
    const copied = new Set<string>();
    for (let queue = [text, mainText]; queue.length > 0; ) {
      const next: string[] = [];
      for (const src of queue) {
        for (const m of src.matchAll(/from\s*["']\.\/([^"']+)["']/g)) {
          const chunk = m[1] as string;
          if (copied.has(chunk)) continue;
          copied.add(chunk);
          const body = await readFile(join(here, "..", "dist", chunk), "utf8");
          await writeFile(join(alone, "dist", chunk), body);
          next.push(body);
        }
      }
      queue = next;
    }
    await writeFile(
      join(alone, "package.json"),
      JSON.stringify({ type: "module", version: "0.0.0-test" }),
    );
    const cwdOpt = { cwd: alone };
    const r = await execFileP(
      process.execPath,
      [join(alone, "dist", "cli.js"), "--version"],
      cwdOpt,
    );
    expect(r.stdout.trim()).toBe("0.0.0-test");
    const s = await execFileP(
      process.execPath,
      [join(alone, "dist", "cli.js"), "schema", "Plan"],
      cwdOpt,
    );
    expect((JSON.parse(s.stdout) as { title: string }).title).toBe("Plan");
  });

  it("compile → verify → check → apply --dry-run → apply --confirm → rollback → diff → schema", async () => {
    const planFile = join(repo.root, "plan.json");
    const bundleFile = join(repo.root, "bundle.json");
    await writeFile(
      planFile,
      JSON.stringify(makePlan({ "src/x.ts": "export {};\n" }, { name: "cli" })),
    );

    const c = await run(["compile", planFile, "-o", bundleFile]);
    expect(c.code, c.stderr).toBe(0);
    const { manifestDigest } = JSON.parse(c.stdout) as { manifestDigest: string };
    expect(manifestDigest).toMatch(/^sha256:/);

    expect((await run(["verify", bundleFile])).code).toBe(0);

    const chk = await run(["check", bundleFile, "--root", repo.root, "--json"]);
    expect(chk.code, chk.stderr).toBe(0);
    expect(JSON.parse(chk.stdout).verdict).toBe("pass");

    const dry = await run(["apply", bundleFile, "--root", repo.root, "--dry-run"]);
    expect(dry.code, dry.stderr).toBe(0);
    expect(JSON.parse(dry.stdout).mode).toBe("dry-run");
    await expect(stat(join(repo.root, "src", "x.ts"))).rejects.toThrow();

    const noConfirm = await run(["apply", bundleFile, "--root", repo.root]);
    expect(noConfirm.code).toBe(2);
    expect(noConfirm.stderr).toContain("ERR_CONFIRM_DIGEST_MISMATCH");
    expect(noConfirm.stderr).toContain("--dry-run");

    const ap = await run(["apply", bundleFile, "--root", repo.root, "--confirm", manifestDigest]);
    expect(ap.code, ap.stderr).toBe(0);
    expect(JSON.parse(ap.stdout).status).toBe("applied");
    expect(await readFile(join(repo.root, "src", "x.ts"), "utf8")).toBe("export {};\n");

    // S-403: verify --tree after apply → ok; --attest writes the in-toto Statement + predicate.
    const attestFile = join(repo.root, "att.intoto.json");
    const vt = await run(["verify", bundleFile, "--tree", repo.root, "--attest", attestFile]);
    expect(vt.code, vt.stderr).toBe(0);
    const vtj = JSON.parse(vt.stdout) as {
      ok: boolean;
      tree: string;
      mismatches: unknown[];
      attestation: { file: string; predicateFile: string; predicateType: string; subjects: number };
    };
    expect(vtj).toMatchObject({ ok: true, tree: "post", mismatches: [] });
    expect(vtj.attestation.predicateType).toBe(
      "https://dragoscv.github.io/axiom/spec/attestation/apply/v1",
    );
    expect(vtj.attestation.subjects).toBe(2); // manifest + src/x.ts
    const statement = JSON.parse(await readFile(attestFile, "utf8")) as {
      _type: string;
      subject: { name: string; digest: { sha256: string } }[];
      predicate: { manifest: { sha256: string }; tree: string; paths: unknown[] };
    };
    expect(statement._type).toBe("https://in-toto.io/Statement/v1");
    expect(statement.subject.map((s) => s.name).sort()).toEqual(["cli", "src/x.ts"]);
    expect(`sha256:${statement.predicate.manifest.sha256}`).toBe(manifestDigest);
    const predicate = JSON.parse(await readFile(vtj.attestation.predicateFile, "utf8")) as unknown;
    expect(predicate).toEqual(statement.predicate);
    // Drift → exit 1, mismatches listed, no attestation written.
    await writeFile(join(repo.root, "src", "x.ts"), "tampered");
    const bad = await run([
      "verify",
      bundleFile,
      "--tree",
      repo.root,
      "--attest",
      join(repo.root, "no.json"),
    ]);
    expect(bad.code).toBe(1);
    const badj = JSON.parse(bad.stdout) as {
      ok: boolean;
      mismatches: { path: string }[];
      attestation?: unknown;
    };
    expect(badj.ok).toBe(false);
    expect(badj.mismatches.map((m) => m.path)).toEqual(["src/x.ts"]);
    expect(badj.attestation).toBeUndefined();
    await expect(stat(join(repo.root, "no.json"))).rejects.toThrow();
    await writeFile(join(repo.root, "src", "x.ts"), "export {};\n");
    // --pre on a manifest compiled without a root → exit 1 with a note.
    const pre = await run(["verify", bundleFile, "--tree", repo.root, "--pre"]);
    expect(pre.code).toBe(1);
    expect(JSON.parse(pre.stdout).note).toMatch(/no preImage/);
    // --attest without --tree is a usage error.
    expect((await run(["verify", bundleFile, "--attest", "x.json"])).code).toBe(2);

    const rb = await run(["rollback", manifestDigest, "--root", repo.root]);
    expect(rb.code, rb.stderr).toBe(0);
    await expect(stat(join(repo.root, "src", "x.ts"))).rejects.toThrow();

    const d = await run(["diff", bundleFile, bundleFile]);
    expect(d.code).toBe(0);
    expect(JSON.parse(d.stdout)).toEqual({ added: [], removed: [], changed: [] });

    const s = await run(["schema", "Plan"]);
    expect(s.code).toBe(0);
    expect(JSON.parse(s.stdout).title).toBe("Plan");
    expect((await run(["schema", "Nope"])).code).toBe(2);
  });

  it("check exits 1 on a failing verdict", async () => {
    const planFile = join(repo.root, "plan.json");
    const bundleFile = join(repo.root, "bundle.json");
    await writeFile(
      planFile,
      JSON.stringify(
        makePlan({ ".env": "AWS_SECRET_ACCESS_KEY=AKIAIOSFODNN7EXAMPLEabcdefghijklmnopqrstu\n" }),
      ),
    );
    expect((await run(["compile", planFile, "-o", bundleFile])).code).toBe(0);
    const chk = await run(["check", bundleFile, "--root", repo.root]);
    expect(chk.code).toBe(1);
    expect(chk.stdout).toMatch(/^FAIL /);
  });

  it("compile accepts a .axm plan; diagnostics → JSON on stdout, exit 2", async () => {
    const axmFile = join(repo.root, "plan.axm");
    const bundleFile = join(repo.root, "bundle.json");
    await writeFile(
      axmFile,
      'axiom "2"\nplan cli-axm {\n  intent "x"\n  artifact "src/x.ts" {\n    inline <<EOF\nexport {};\n\nEOF\n  }\n}\n',
    );
    const c = await run(["compile", axmFile, "-o", bundleFile]);
    expect(c.code, c.stderr).toBe(0);
    const bundle = JSON.parse(await readFile(bundleFile, "utf8")) as {
      manifest: { name: string; artifacts: { path: string }[] };
    };
    expect(bundle.manifest.name).toBe("cli-axm");
    expect(bundle.manifest.artifacts.map((a) => a.path)).toEqual(["src/x.ts"]);

    await writeFile(axmFile, 'axiom "2"\nplan bad {\n  intent 42\n}\n');
    const bad = await run(["compile", axmFile]);
    expect(bad.code).toBe(2);
    const out = JSON.parse(bad.stdout) as {
      code: string;
      diagnostics: { range: { start: { line: number; column: number } } }[];
    };
    expect(out.code).toBe("ERR_INVALID_PLAN");
    expect(out.diagnostics[0]?.range.start).toEqual({ line: 3, column: 10 });
  });

  it("emitters lists web@2.0.0 templates via --emitter; compile renders a template source through it", async () => {
    const empty = await run(["emitters", "--json"]);
    expect(JSON.parse(empty.stdout)).toEqual([]);
    const WEB = join(here, "..", "..", "emitters-web");
    const list = await run(["emitters", "--emitter", WEB]);
    expect(list.code).toBe(0);
    const lines = list.stdout.trim().split("\n");
    expect(lines).toHaveLength(7);
    expect(lines[0]).toMatch(/^web@2\.0\.0: biome\.config - .+/);
    const json = await run(["emitters", "--json", "--emitter", WEB]);
    const rows = JSON.parse(json.stdout) as { emitter: string; template: string }[];
    expect(rows.map((r) => r.template)).toContain("hono.route");

    const planFile = join(repo.root, "tpl.json");
    await writeFile(
      planFile,
      JSON.stringify({
        apiVersion: "axiom.dev/v2",
        kind: "Plan",
        name: "tpl",
        intent: "template via cli",
        artifacts: [
          {
            path: "src/routes/health.ts",
            source: {
              type: "template",
              emitter: "web",
              template: "hono.route",
              params: { name: "health", path: "/health", methods: ["GET"] },
            },
          },
        ],
      }),
    );
    const c = await run(["compile", planFile, "--emitter", WEB]);
    expect(c.code, c.stderr).toBe(0);
    const bundle = JSON.parse(c.stdout) as {
      manifest: {
        toolchain: { emitters: Record<string, string> };
        artifacts: { origin?: string }[];
      };
    };
    expect(bundle.manifest.toolchain.emitters).toEqual({ web: "2.0.0" });
    expect(bundle.manifest.artifacts[0]?.origin).toBe("template");

    await writeFile(
      planFile,
      JSON.stringify({
        apiVersion: "axiom.dev/v2",
        kind: "Plan",
        name: "tpl",
        intent: "x",
        artifacts: [
          { path: "a", source: { type: "template", emitter: "nope", template: "x", params: {} } },
        ],
      }),
    );
    const bad = await run(["compile", planFile, "--emitter", WEB]);
    expect(bad.code).toBe(2);
    expect(JSON.parse(bad.stderr.trim().split("\n").at(-1) ?? "{}")).toMatchObject({
      code: "ERR_EMITTER_UNKNOWN",
    });
  });

  it.each([
    ["2025 initialize handshake (default client)", undefined, "legacy"],
    ["2026-07-28 pinned", { mode: { pin: "2026-07-28" } }, "modern"],
  ] as const)(
    "mcp verb over real stdio — %s — keeps stdout clean",
    async (_label, negotiation, era) => {
      await mkdir(join(repo.root, "sub"), { recursive: true });
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [CLI, "mcp", "--root", repo.root, "--log-level", "debug", "--tools", "full"],
        stderr: "pipe",
      });
      const client = new Client(
        { name: "stdio-test", version: "0.0.0" },
        negotiation === undefined ? {} : { versionNegotiation: negotiation },
      );
      await client.connect(transport);
      try {
        expect(client.getProtocolEra()).toBe(era);
        const { tools } = await client.listTools();
        expect(tools).toHaveLength(TOOL_DEFS.length);
        const r = await client.callTool({ name: "axiom_roots_list", arguments: {} });
        expect((r.structuredContent as { roots: unknown[] }).roots).toHaveLength(1);
        const v = await client.callTool({
          name: "axiom_plan_validate",
          arguments: { plan: makePlan({ "a.txt": "a" }) },
        });
        expect((v.structuredContent as { ok: boolean }).ok).toBe(true);
      } finally {
        await client.close();
      }
    },
  );

  it("mcp --wire 2026-only rejects a 2025 client; --wire bogus is a usage error", async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [CLI, "mcp", "--root", repo.root, "--wire", "2026-only"],
      stderr: "pipe",
    });
    const client = new Client({ name: "stdio-legacy", version: "0.0.0" });
    await expect(client.connect(transport)).rejects.toThrow();
    await client.close().catch(() => undefined);
    const bad = await run(["mcp", "--root", repo.root, "--wire", "1999"]);
    expect(bad.code).toBe(2);
    expect(bad.stderr).toContain("--wire");
  });

  it("snapshot writes a RepoSnapshot; snapshot-diff reports changes; schema RepoSnapshot works", async () => {
    await mkdir(join(repo.root, "src"), { recursive: true });
    await writeFile(join(repo.root, "src", "a.ts"), "1");
    await writeFile(join(repo.root, ".gitignore"), "*.log\n");
    await writeFile(join(repo.root, "x.log"), "skip");
    const a = join(repo.root, "a.json");
    const b = join(repo.root, "b.json");
    const r1 = await run(["snapshot", "--root", repo.root, "-o", a, "--exclude", "*.json"]);
    expect(r1.code).toBe(0);
    const s1 = JSON.parse(r1.stdout) as {
      snapshotDigest: string;
      files: number;
      truncated: boolean;
    };
    expect(s1.files).toBe(2);
    expect(s1.truncated).toBe(false);
    const snapA = JSON.parse(await readFile(a, "utf8")) as {
      snapshotDigest: string;
      body: { files: { path: string }[] };
    };
    expect(snapA.snapshotDigest).toBe(s1.snapshotDigest);
    expect(snapA.body.files.map((f) => f.path)).toEqual([".gitignore", "src/a.ts"]);
    await writeFile(join(repo.root, "src", "a.ts"), "2");
    await writeFile(join(repo.root, "src", "b.ts"), "3");
    const r2 = await run(["snapshot", "--root", repo.root, "-o", b, "--exclude", "*.json"]);
    expect(r2.code).toBe(0);
    const d = await run(["snapshot-diff", a, b]);
    expect(d.code).toBe(0);
    const diff = JSON.parse(d.stdout) as {
      added: string[];
      removed: string[];
      changed: { path: string }[];
    };
    expect(diff.added).toEqual(["src/b.ts"]);
    expect(diff.removed).toEqual([]);
    expect(diff.changed.map((c) => c.path)).toEqual(["src/a.ts"]);
    const bad = await run(["snapshot", "--root", repo.root, "--include", "../x"]);
    expect(bad.code).toBe(2);
    expect(bad.stderr).toContain("ERR_CONTAINMENT");
    const sch = await run(["schema", "RepoSnapshot"]);
    expect(sch.code).toBe(0);
    expect((JSON.parse(sch.stdout) as { title: string }).title).toBe("RepoSnapshot");
  });
});
