import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runInit } from "./init.js";

const roots: string[] = [];

async function newRoot(): Promise<string> {
  const r = await mkdtemp(join(tmpdir(), "axiom-user-"));
  roots.push(r);
  return r;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

async function exists(p: string): Promise<boolean> {
  return stat(p).then(
    () => true,
    () => false,
  );
}

describe("setup init --user (S-1420)", () => {
  it("wires the home harness and drops the end-user skill, without a repo profile or .gitignore", async () => {
    const home = await newRoot();
    await runInit({ root: home, harness: "claude", user: true });

    // The harness wiring and the policy layer are written under the home.
    expect(await exists(join(home, ".claude", "settings.json"))).toBe(true);
    expect(await exists(join(home, ".axiom", "gate-profile.json"))).toBe(true);

    // The end-user skill is written and names the user-level command.
    const skill = await readFile(join(home, ".claude", "skills", "axiom", "SKILL.md"), "utf8");
    expect(skill).toContain("axiom setup init --user");
    expect(skill).toContain("axiom journal undo last");

    // A repo-only artefact is NOT written into a home.
    expect(await exists(join(home, ".gitignore"))).toBe(false);
    expect(await exists(join(home, ".axiom", "profiles"))).toBe(false);
  });

  it("still writes the repo profile and .gitignore without --user", async () => {
    const root = await newRoot();
    await runInit({ root, harness: "claude", profileName: "demo" });
    expect(await exists(join(root, ".gitignore"))).toBe(true);
    expect(await exists(join(root, ".axiom", "profiles", "demo.json"))).toBe(true);
    expect(await exists(join(root, ".claude", "skills", "axiom", "SKILL.md"))).toBe(false);
  });
});
