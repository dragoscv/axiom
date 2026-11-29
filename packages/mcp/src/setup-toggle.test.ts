import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { setupToggleMain } from "./setup-toggle.js";

const roots: string[] = [];

async function newRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "axiom-toggle-"));
  roots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

function collector() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: { stdout: (s: string) => out.push(s), stderr: (s: string) => err.push(s) },
  };
}

async function exists(p: string): Promise<boolean> {
  return stat(p).then(
    () => true,
    () => false,
  );
}

describe("axiom setup off / on / remove (S-1417)", () => {
  it("unwires a root reached through an alias of the real path (CI: RUNNER~1, /var)", async () => {
    const root = await newRoot();
    await mkdir(join(root, ".github", "hooks"), { recursive: true });
    const file = join(root, ".github", "hooks", "axiom-gate.json");
    await writeFile(
      file,
      JSON.stringify({
        hooks: {
          preToolUse: [
            { matcher: "Write", hooks: [{ type: "command", command: "axiom gate --stdin" }] },
          ],
        },
      }),
      "utf8",
    );
    // The root as the shell sees it when it is a symlink/junction (or a Windows 8.3 short name):
    // `resolveContained` compares REAL paths, so writing through the alias was refused as an
    // escape and `setup off` failed with ERR_CONTAINMENT on every hosted runner.
    const alias = await mkdtemp(join(tmpdir(), "axiom-toggle-alias-"));
    roots.push(alias);
    await rm(alias, { recursive: true, force: true });
    await symlink(root, alias, process.platform === "win32" ? "junction" : "dir");

    const { out, io } = collector();
    expect(await setupToggleMain("off", ["--root", alias], io)).toBe(0);
    expect(out.join("\n")).toContain("removed 1 axiom hook entry");
    expect(await readFile(file, "utf8")).not.toContain("axiom gate");
  });

  it("off strips the gate entry and keeps every other hook entry", async () => {
    const root = await newRoot();
    await mkdir(join(root, ".github", "hooks"), { recursive: true });
    const file = join(root, ".github", "hooks", "axiom-gate.json");
    await writeFile(
      file,
      JSON.stringify({
        hooks: {
          preToolUse: [
            { matcher: "Write", hooks: [{ type: "command", command: "axiom gate --stdin" }] },
            { matcher: "Read", hooks: [{ type: "command", command: "my-other-tool check" }] },
          ],
        },
      }),
      "utf8",
    );
    const { out, io } = collector();
    expect(await setupToggleMain("off", ["--root", root], io)).toBe(0);
    const text = await readFile(file, "utf8");
    expect(text).toContain("my-other-tool");
    expect(text).not.toContain("axiom gate");
    const doc = JSON.parse(text) as { hooks: { preToolUse: unknown[] } };
    expect(doc.hooks.preToolUse).toHaveLength(1);
    expect(out.join("\n")).toContain("removed 1 axiom hook entry");
  });

  it("off removes the containers it emptied and is idempotent", async () => {
    const root = await newRoot();
    await mkdir(join(root, ".claude"), { recursive: true });
    const file = join(root, ".claude", "settings.json");
    await writeFile(
      file,
      JSON.stringify({
        hooks: { PreToolUse: [{ hooks: [{ type: "command", command: "axiom gate --stdin" }] }] },
      }),
      "utf8",
    );
    expect(await setupToggleMain("off", ["--root", root], collector().io)).toBe(0);
    const after1 = await readFile(file, "utf8");
    expect(JSON.parse(after1)).toEqual({});
    const second = collector();
    expect(await setupToggleMain("off", ["--root", root], second.io)).toBe(0);
    expect(await readFile(file, "utf8")).toBe(after1);
    expect(second.out.join("\n")).toContain("up to date");
  });

  it("--dry-run plans the change and writes nothing", async () => {
    const root = await newRoot();
    await mkdir(join(root, ".github", "hooks"), { recursive: true });
    const file = join(root, ".github", "hooks", "axiom-gate.json");
    const before = JSON.stringify({
      hooks: { preToolUse: [{ hooks: [{ type: "command", command: "axiom gate --stdin" }] }] },
    });
    await writeFile(file, before, "utf8");
    const { out, io } = collector();
    expect(await setupToggleMain("off", ["--root", root, "--dry-run"], io)).toBe(0);
    expect(await readFile(file, "utf8")).toBe(before);
    expect(out.join("\n")).toContain("axiom setup off --dry-run");
  });

  it("remove also strips the MCP entry and deletes the policy files", async () => {
    const root = await newRoot();
    await mkdir(join(root, ".vscode"), { recursive: true });
    await mkdir(join(root, ".axiom"), { recursive: true });
    const mcp = join(root, ".vscode", "mcp.json");
    await writeFile(
      mcp,
      JSON.stringify({ servers: { axiom: { command: "npx" }, other: { command: "x" } } }),
      "utf8",
    );
    const policy = join(root, ".axiom", "gate-profile.json");
    await writeFile(policy, "{}", "utf8");
    expect(await setupToggleMain("remove", ["--root", root], collector().io)).toBe(0);
    const doc = JSON.parse(await readFile(mcp, "utf8")) as { servers: Record<string, unknown> };
    expect(doc.servers).toEqual({ other: { command: "x" } });
    expect(await exists(policy)).toBe(false);
    // `off` keeps the policy: check the difference is real.
  });

  it("on refuses a repository that was never wired", async () => {
    const root = await newRoot();
    const { out, io } = collector();
    expect(await setupToggleMain("on", ["--root", root], io)).toBe(1);
    expect(out.join("\n")).toContain("was never wired");
  });

  it("off keeps a policy file that remove would delete", async () => {
    const root = await newRoot();
    await mkdir(join(root, ".axiom"), { recursive: true });
    const policy = join(root, ".axiom", "gate-profile.json");
    await writeFile(policy, "{}", "utf8");
    expect(await setupToggleMain("off", ["--root", root], collector().io)).toBe(0);
    expect(await exists(policy)).toBe(true);
  });
});
