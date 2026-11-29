/**
 * `axiom doctor --fix` (S-1414): only an allow-listed remedy runs, at most once each, in a fixed
 * order, with the exact argv the check names — and it is REFUSED (non-zero, nothing spawned) when
 * the environment cannot carry it out.
 *
 * No network and no real global install: a tiny `npm` shim is generated into a temp dir that is
 * put FIRST on a hermetic `PATH`. The shim appends its own `process.argv` to a log file, so the
 * test asserts the EXACT argv the doctor passed. The `axiom` the wiring needs is created BY the
 * shim (as a real global install would), which is what flips `hook.bin` to `ok`.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { COMMANDS, checkOptions, resolveCommand } from "./cli-commands.js";
import { type DoctorOptions, FIX_INSTALL_TIMEOUT_MS, runDoctor } from "./doctor.js";
import { runInit } from "./init.js";
import { tmpRepo } from "./test-helpers.js";

const execFileP = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(here, "..", "dist", "cli.js");
const hasDist = existsSync(CLI);

const WIN = process.platform === "win32";
/** The version the doctor under test runs (`binFix` pins the install to it). */
const VERSION = "9.9.9";
const OLD_VERSION = "3.0.0";

const ORIGINAL = { PATH: process.env.PATH, Path: process.env.Path };

let dirs: Awaited<ReturnType<typeof tmpRepo>>[] = [];
const tempDir = async (prefix: string) => {
  const d = await tmpRepo(prefix);
  dirs.push(d);
  return d.root;
};

beforeEach(() => {
  dirs = [];
});
afterEach(async () => {
  process.env.PATH = ORIGINAL.PATH;
  process.env.Path = ORIGINAL.Path;
  await Promise.all(dirs.map((d) => d.cleanup()));
});

/** Replace the whole PATH (no ambient `npm`/`axiom` can decide the verdict). */
function setPath(dir: string): void {
  process.env.PATH = dir;
  process.env.Path = dir;
}

/**
 * A fake global `npm`: writes the argv it was handed to `log`, and creates the bin the repo wiring
 * then resolves (what a real `npm install -g` does). BOTH names are created, on every platform:
 * the Copilot wiring declares `axiom` (command/bash) and `axiom.cmd` (powershell), and `doctor`'s
 * `hook.bin` check resolves every declared command against this host, so a one-name bin leaves the
 * check failing on POSIX (a POSIX `npm i -g` writes no `axiom.cmd`) and the flip below unreachable.
 * `<bin>/npm` is a tiny launcher (a POSIX shebang script / a `.cmd`) around one `.mjs` body, so the
 * shim is spawnable on every OS.
 */
async function npmShim(binDir: string): Promise<{ log: string; axiom: string; shim: string }> {
  const log = join(binDir, "npm.log");
  const axiom = join(binDir, WIN ? "axiom.cmd" : "axiom");
  const shim = join(binDir, "npm-shim.mjs");
  await writeFile(log, "");
  await writeFile(
    shim,
    [
      'import { appendFileSync } from "node:fs";',
      `appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + "\\n");`,
      ...["axiom", "axiom.cmd"].map(
        (name) => `appendFileSync(${JSON.stringify(join(binDir, name))}, "#!/bin/sh\\nexit 0\\n");`,
      ),
      "",
    ].join("\n"),
  );
  if (WIN) {
    const cmd = join(binDir, "npm.cmd");
    await writeFile(cmd, `@echo off\r\n"${process.execPath}" "${shim}" %*\r\n`);
    return { log, axiom, shim };
  }
  const link = join(binDir, "npm");
  await writeFile(link, `#!/bin/sh\nexec "${process.execPath}" "${shim}" "$@"\n`);
  await chmod(link, 0o755);
  return { log, axiom, shim };
}

/** A resolvable `axiom` (a plain file is enough for `resolveHookProgram`); both names, see above. */
async function axiomShim(binDir: string): Promise<void> {
  for (const name of ["axiom", "axiom.cmd"]) {
    await writeFile(join(binDir, name), "#!/bin/sh\nexit 0\n");
  }
}

const readLog = (p: string) => readFile(p, "utf8").catch(() => "");

describe("axiom doctor --fix (S-1414)", () => {
  let repo: Awaited<ReturnType<typeof tmpRepo>>;

  /** The seam that makes the fake install observable: version 9.9.9 once the shim has run. */
  const locateBinAfterInstall = (log: string): NonNullable<DoctorOptions["locateBin"]> => {
    return async () => {
      const ran = (await readLog(log)).trim() !== "";
      return {
        path: WIN ? "C:\\npm\\axiom.cmd" : "/usr/bin/axiom",
        version: ran ? VERSION : OLD_VERSION,
      };
    };
  };

  beforeEach(async () => {
    repo = await tmpRepo("axiom-doctor-fix-");
    dirs.push(repo);
  });

  const base = (over: Partial<DoctorOptions> = {}): DoctorOptions => ({
    root: repo.root,
    version: VERSION,
    probe: async () => ({ ms: 50, exit: 0 }),
    home: repo.root,
    hookLogs: [],
    locateNode: async () => "/usr/bin/node",
    ...over,
  });
  const byId = (r: Awaited<ReturnType<typeof runDoctor>>, id: string) =>
    r.checks.find((c) => c.id === id);

  it("runs the hint's install with the EXACT argv and flips bin + hook.bin to ok", async () => {
    const bin = await tempDir("axiom-fix-bin-");
    const { log } = await npmShim(bin);
    setPath(bin);
    // The wiring calls the bare `axiom`, which this hermetic PATH does not have: hook.bin fails.
    await runInit({ root: repo.root, profileName: "demo" });
    const locateBin = locateBinAfterInstall(log);

    const before = await runDoctor(base({ locateBin }));
    expect(byId(before, "bin")?.status).toBe("warn");
    expect(byId(before, "bin")?.fixable).toBe(true);
    expect(byId(before, "hook.bin")?.status).toBe("fail");
    expect(byId(before, "hook.bin")?.fixable).toBe(true);
    expect(before.ok).toBe(false);
    expect(await readLog(log)).toBe("");

    const lines: string[] = [];
    const after = await runDoctor(base({ locateBin, fix: true, fixLog: (l) => lines.push(l) }));

    expect(byId(after, "bin")?.status).toBe("ok");
    expect(byId(after, "hook.bin")?.status).toBe("ok");
    expect(after.ok).toBe(true);
    expect(after.fixes).toEqual([
      {
        id: "bin",
        command: `npm install -g @codai/axiom-mcp@${VERSION}`,
        result: "ran",
        before: "warn",
        after: "ok",
      },
      expect.objectContaining({ id: "hook.bin", result: "ran", before: "fail", after: "ok" }),
    ]);
    // The shim saw exactly the argv the hint names, pinned to the running CLI version.
    expect((await readLog(log)).trim()).toBe(
      JSON.stringify(["install", "-g", `@codai/axiom-mcp@${VERSION}`]),
    );
    // What it is about to run is printed BEFORE it runs, and before the before -> after line.
    const ran = lines.findIndex((l) =>
      /fix: running .*npm.*install -g @codai\/axiom-mcp@9\.9\.9/.test(l),
    );
    const flipped = lines.findIndex((l) => /fix: bin warn -> ok/i.test(l));
    expect(ran).toBeGreaterThanOrEqual(0);
    expect(flipped).toBeGreaterThan(ran);
  });

  it("without --fix nothing is executed and the JSON is byte-identical", async () => {
    const bin = await tempDir("axiom-fix-bin-");
    const { log } = await npmShim(bin);
    setPath(bin);
    await axiomShim(bin); // hook.bin resolvable for the plain run; the npm shim still must not run
    await runInit({ root: repo.root, profileName: "demo" });
    const locateBin = locateBinAfterInstall(log);

    const absent = await runDoctor(base({ locateBin }));
    const explicitOff = await runDoctor(base({ locateBin, fix: false }));

    expect(await readLog(log)).toBe(""); // never spawned
    expect(absent.fixes).toBeUndefined();
    expect(explicitOff.fixes).toBeUndefined();
    expect(JSON.stringify(explicitOff)).toBe(JSON.stringify(absent));
  });

  it("refuses the bin fix when npm is not on PATH: names it, executes nothing, exits non-zero", async () => {
    // An `axiom` on PATH keeps hook.bin `ok`, so the ONLY fault is the bin warning: without the
    // refusal the run would exit 0, which is exactly what must not happen.
    const onPath = await tempDir("axiom-fix-path-");
    await axiomShim(onPath);
    setPath(onPath);
    const elsewhere = await tempDir("axiom-fix-elsewhere-");
    const { log } = await npmShim(elsewhere); // a real recorder, deliberately NOT on PATH
    await runInit({ root: repo.root, profileName: "demo" });
    const locateBin: NonNullable<DoctorOptions["locateBin"]> = async () => ({
      path: "/usr/bin/axiom",
      version: OLD_VERSION,
    });

    const quiet = await runDoctor(base({ locateBin }));
    expect(byId(quiet, "bin")?.status).toBe("warn");
    expect(quiet.ok).toBe(true);

    const lines: string[] = [];
    const refd = await runDoctor(base({ locateBin, fix: true, fixLog: (l) => lines.push(l) }));
    expect(await readLog(log)).toBe(""); // nothing was executed
    expect(refd.ok).toBe(false); // a refused remedy is never a silent success
    expect(refd.fixes).toEqual([
      expect.objectContaining({ id: "bin", result: "refused", before: "warn" }),
    ]);
    expect(refd.fixes?.[0]?.after).toBeUndefined();
    expect(refd.fixes?.[0]?.reason).toContain("npm is not on PATH");
    expect(lines.some((l) => /refused .*npm is not on PATH/.test(l))).toBe(true);
  });

  it("the command table declares --fix on setup doctor (and its alias routes to it)", () => {
    const cmd = COMMANDS.find((c) => c.path.join(" ") === "setup doctor");
    expect(cmd).toBeDefined();
    const fix = cmd?.options.find((o) => o.name === "fix");
    expect(fix?.type).toBe("boolean");
    expect(cmd?.usage).toContain("[--fix]");
    expect(cmd === undefined ? "?" : checkOptions(cmd, ["--fix"])).toBeUndefined();
    expect(resolveCommand(["doctor", "--fix"])?.cmd.path).toEqual(["setup", "doctor"]);
  });
});

// skipIf: the CLI wiring is only observable through the built dist (absent until `pnpm build`).
describe.skipIf(!hasDist)("axiom doctor --fix through the built CLI", () => {
  interface Run {
    code: number;
    stdout: string;
    stderr: string;
  }
  async function run(args: string[], env: NodeJS.ProcessEnv): Promise<Run> {
    try {
      const { stdout, stderr } = await execFileP(process.execPath, [CLI, ...args], {
        maxBuffer: 16 * 1024 * 1024,
        env,
      });
      return { code: 0, stdout, stderr };
    } catch (e) {
      const err = e as { code?: number; stdout?: string; stderr?: string };
      return { code: err.code ?? -1, stdout: err.stdout ?? "", stderr: err.stderr ?? "" };
    }
  }

  it("--json without --fix carries no `fixes`; with --fix the refusal reaches stdout JSON (exit 2)", async () => {
    const repo = await tmpRepo("axiom-doctor-fix-cli-");
    const empty = await tempDir("axiom-fix-empty-");
    dirs.push(repo);
    // Hermetic PATH with no `npm` and no `axiom`: deterministic on every machine.
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: empty, Path: empty };

    const plain = await run(["doctor", "--root", repo.root, "--json"], env);
    const plainDoc = JSON.parse(plain.stdout) as { checks: { id: string }[]; fixes?: unknown };
    expect(plainDoc.fixes).toBeUndefined();
    expect(plainDoc.checks.some((c) => c.id === "bin")).toBe(true);

    const fixed = await run(["doctor", "--root", repo.root, "--json", "--fix"], env);
    expect(fixed.code).toBe(2);
    const doc = JSON.parse(fixed.stdout) as {
      ok: boolean;
      fixes: { id: string; result: string; reason?: string }[];
    };
    expect(doc.ok).toBe(false);
    expect(doc.fixes[0]).toMatchObject({ id: "bin", result: "refused" });
    expect(doc.fixes[0]?.reason).toContain("npm is not on PATH");
    // Progress went to stderr, so stdout stayed one parseable JSON document.
    expect(fixed.stderr).toContain("fix: refused");
  }, 120_000);
});

describe("doctor --fix constants", () => {
  it("gives npm a real budget", () => {
    expect(FIX_INSTALL_TIMEOUT_MS).toBeGreaterThanOrEqual(60_000);
  });
});
