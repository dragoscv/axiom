import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  LICENSES_USAGE,
  licensesMain,
  NON_AFFILIATION,
  PROJECT_LICENSE,
  parseNotices,
  renderLicenses,
} from "./licenses.js";
import { type TmpRepo, tmpRepo } from "./test-helpers.js";

let repo: TmpRepo;
beforeEach(async () => {
  repo = await tmpRepo("axiom-licenses-");
});
afterEach(async () => {
  await repo.cleanup();
});

function io() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: { stdout: (s: string) => out.push(s), stderr: (s: string) => err.push(s) },
  };
}

const FIXTURE = [
  "| Package | Version | License | Repository |",
  "| --- | --- | --- | --- |",
  "| zod | 4.6.7 | MIT | https://github.com/colinhacks/zod |",
  "| chevrotain | 13.2.0 | Apache-2.0 | https://github.com/Chevrotain/chevrotain |",
  "",
].join("\n");

const execFileP = promisify(execFile);
/** The release-time generator. The per-package notices file is git-ignored and produced at pack
 * time by `scripts/gen-third-party-notices.mjs`, so a clean checkout has none to read. */
const GEN_NOTICES = fileURLToPath(
  new URL("../../../scripts/gen-third-party-notices.mjs", import.meta.url),
);

describe("axiom licenses (S-1427)", () => {
  it("parses the shipped notices file", async () => {
    // Generate exactly what the released tarball ships (the file is git-ignored, so a clean
    // checkout has none), then parse that - not a hand-written fixture.
    const file = join(repo.root, "THIRD_PARTY_NOTICES.md");
    await execFileP(process.execPath, [GEN_NOTICES, "--package", "packages/mcp", "--out", file]);
    const rows = parseNotices(await readFile(file, "utf8"));
    // The MCP bundle graph has > 10 third-party packages; 0 would mean the parser regressed.
    expect(rows.length).toBeGreaterThanOrEqual(10);
    expect(rows.find((r) => r.name === "zod")?.license).toBe("MIT");
    expect(rows.every((r) => r.name !== "Package")).toBe(true);
  }, 30_000);

  it("reads only data rows: header/separator are skipped, prose yields nothing", () => {
    expect(parseNotices(FIXTURE)).toHaveLength(2);
    expect(parseNotices("no table here")).toEqual([]);
    expect(parseNotices("| a | b |\n")).toEqual([]);
  });

  it("renderLicenses names the project licence, the packages and the non-affiliation line", () => {
    const out = renderLicenses({
      version: "4.0.0",
      license: PROJECT_LICENSE,
      noticesPath: "THIRD_PARTY_NOTICES.md",
      packages: [{ name: "zod", version: "4.6.7", license: "MIT" }],
      nonAffiliation: NON_AFFILIATION,
    }).join("\n");
    expect(out).toContain(PROJECT_LICENSE);
    expect(out).toContain("zod@4.6.7");
    expect(out).toContain(NON_AFFILIATION);
    expect(out).toContain("4.0.0");
  });

  it("--notices: prints the fixture and exits 0", async () => {
    const file = join(repo.root, "THIRD_PARTY_NOTICES.md");
    await writeFile(file, FIXTURE, "utf8");
    const { io: h, out, err } = io();
    const code = await licensesMain(["--notices", file], h);
    expect(code).toBe(0);
    expect(err).toEqual([]);
    const text = out.join("\n");
    expect(text).toContain("zod@4.6.7");
    expect(text).toContain("chevrotain@13.2.0");
    expect(text).toContain(NON_AFFILIATION);
  });

  it("--json emits a structured result the caller can parse", async () => {
    const file = join(repo.root, "THIRD_PARTY_NOTICES.md");
    await writeFile(file, FIXTURE, "utf8");
    const { io: h, out } = io();
    expect(await licensesMain(["--notices", file, "--json"], h)).toBe(0);
    const parsed = JSON.parse(out.join("")) as { packages: unknown[]; license: string };
    expect(parsed.license).toBe(PROJECT_LICENSE);
    expect(parsed.packages).toHaveLength(2);
  });

  it("a missing notices file exits 2 with ERR_NOT_FOUND (never a silent empty pass)", async () => {
    const { io: h, out, err } = io();
    const code = await licensesMain(["--notices", join(repo.root, "nope.md")], h);
    expect(code).toBe(2);
    expect(out).toEqual([]);
    expect(err.join("\n")).toContain("ERR_NOT_FOUND");
  });

  it("--root without a notices file exits 2", async () => {
    const { io: h, err } = io();
    const code = await licensesMain(["--root", repo.root], h);
    expect(code).toBe(2);
    expect(err.join("\n")).toContain("ERR_NOT_FOUND");
  });

  it("--root finds packages/mcp/THIRD_PARTY_NOTICES.md under a repo root", async () => {
    const dir = join(repo.root, "packages", "mcp");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "THIRD_PARTY_NOTICES.md"), FIXTURE, "utf8");
    const { io: h, out } = io();
    const code = await licensesMain(["--root", repo.root], h);
    expect(code).toBe(0);
    expect(out.join("\n")).toContain("zod@4.6.7");
  });

  it("usage error (unknown flag) exits 2 and prints the usage", async () => {
    const { io: h, err } = io();
    expect(await licensesMain(["--nope"], h)).toBe(2);
    expect(err.join("\n")).toContain(LICENSES_USAGE.split("\n")[0]);
  });
});
