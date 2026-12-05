import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runInit } from "./init.js";
import { reportMain } from "./report.js";

const roots: string[] = [];

async function newRoot(): Promise<string> {
  const r = await mkdtemp(join(tmpdir(), "axiom-preset-"));
  roots.push(r);
  return r;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

async function profile(root: string): Promise<{
  commands?: { pack?: string; packs?: string[] };
  outside?: string;
  override?: boolean;
  pii?: boolean;
}> {
  return JSON.parse(await readFile(join(root, ".axiom", "gate-profile.json"), "utf8")) as never;
}

describe("setup init --preset (S-1417)", () => {
  it("starter writes the core pack only", async () => {
    const root = await newRoot();
    await runInit({ root, harness: "copilot", preset: "starter" });
    expect((await profile(root)).commands?.pack).toBe("core");
  });

  it("the default and shared-clone write the house pack", async () => {
    const a = await newRoot();
    await runInit({ root: a, harness: "copilot" });
    expect((await profile(a)).commands?.pack).toBe("house");
    const b = await newRoot();
    await runInit({ root: b, harness: "copilot", preset: "shared-clone" });
    expect((await profile(b)).commands?.pack).toBe("house");
  });

  it("strict adds every topic pack and tightens the posture", async () => {
    const root = await newRoot();
    await runInit({ root, harness: "copilot", preset: "strict" });
    const doc = await profile(root);
    expect(doc.commands?.pack).toBe("house");
    expect(doc.commands?.packs).toContain("cloud");
    expect(doc.outside).toBe("deny");
    expect(doc.override).toBe(false);
    expect(doc.pii).toBe(true);
  });
});

describe("axiom report default output (S-1417)", () => {
  it("writes axiom-report.html when --out is omitted", async () => {
    const root = await newRoot();
    const out: string[] = [];
    const err: string[] = [];
    const code = await reportMain(["--root", root], {
      stdout: (s: string) => out.push(s),
      stderr: (s: string) => err.push(s),
      cwd: root,
    });
    expect(err.join("\n")).toBe("");
    expect(code).toBe(0);
    const wrote = await stat(join(root, "axiom-report.html")).then(
      () => true,
      () => false,
    );
    expect(wrote).toBe(true);
    expect(out.join("\n")).toContain("axiom-report.html");
  });
});
