import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tryMain } from "./try.js";

const roots: string[] = [];
let savedHome: string | undefined;
let savedProfile: string | undefined;

beforeEach(async () => {
  savedHome = process.env.HOME;
  savedProfile = process.env.USERPROFILE;
  // A temp HOME keeps the judgement to the built-in policy (no ~/.axiom the developer happens to have).
  const home = await mkdtemp(join(tmpdir(), "axiom-try-home-"));
  roots.push(home);
  process.env.HOME = home;
  process.env.USERPROFILE = home;
});

afterEach(async () => {
  if (savedHome === undefined) delete process.env.HOME;
  else process.env.HOME = savedHome;
  if (savedProfile === undefined) delete process.env.USERPROFILE;
  else process.env.USERPROFILE = savedProfile;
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

describe("axiom try", () => {
  it("reports no wiring and exits 1 when nothing is wired (S-1417)", async () => {
    const root = await mkdtemp(join(tmpdir(), "axiom-try-"));
    roots.push(root);
    const { out, io } = collector();
    const code = await tryMain(["--root", root], io);
    expect(code).toBe(1);
    expect(out.join("\n")).toContain("no axiom hook is wired");
  });

  it("judges the canned calls in-process when the wired program cannot be resolved", async () => {
    const root = await mkdtemp(join(tmpdir(), "axiom-try-"));
    roots.push(root);
    await mkdir(join(root, ".github", "hooks"), { recursive: true });
    await writeFile(
      join(root, ".github", "hooks", "axiom-gate.json"),
      JSON.stringify({
        hooks: {
          preToolUse: [{ hooks: [{ type: "command", command: "axiom-not-on-path gate --stdin" }] }],
        },
      }),
      "utf8",
    );
    const { out, io, err } = collector();
    const code = await tryMain(["--root", root], io);
    const text = out.join("\n");
    expect(err.join("\n")).toBe("");
    // The program is missing, so every row is judged in-process and says so.
    expect(text).toContain("wired hook(s): 1");
    expect(text).toContain("in-process");
    // The two built-in HARD invariants are answered as expected (the policy file and a root delete
    // are denied); the other two rows are informational.
    expect(text).toContain("DENY");
    expect(text).toContain("info");
    expect(text).toContain("2/2 hard invariants answered as expected (2 informational)");
    expect(code).toBe(0);
  });

  it("--json carries the rows and the wired command", async () => {
    const root = await mkdtemp(join(tmpdir(), "axiom-try-"));
    roots.push(root);
    await mkdir(join(root, ".claude"), { recursive: true });
    await writeFile(
      join(root, ".claude", "settings.json"),
      JSON.stringify({
        hooks: { PreToolUse: [{ hooks: [{ command: "axiom-not-on-path gate" }] }] },
      }),
      "utf8",
    );
    const { out, io } = collector();
    const code = await tryMain(["--root", root, "--json"], io);
    const doc = JSON.parse(out.join("")) as {
      wired: { command: string }[];
      rows: { got: string; want: string; how: string }[];
      ok: boolean;
    };
    expect(doc.wired[0]?.command).toContain("axiom-not-on-path");
    expect(doc.rows).toHaveLength(4);
    expect(doc.rows.every((r) => r.how === "in-process")).toBe(true);
    expect(doc.ok).toBe(true);
    expect(code).toBe(0);
  });
});
