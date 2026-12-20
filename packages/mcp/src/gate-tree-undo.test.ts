import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { gateMain } from "./gate.js";
import { listUndoSessions } from "./undo.js";

const roots: string[] = [];

async function newRoot(): Promise<string> {
  const r = await mkdtemp(join(tmpdir(), "axiom-treeundo-"));
  roots.push(r);
  return r;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

function claudePayload(root: string, command: string): string {
  return JSON.stringify({
    session_id: "s-tree",
    hook_event_name: "PreToolUse",
    cwd: root,
    tool_name: "Bash",
    tool_input: { command },
  });
}

describe("the gate snapshots a tree before an allowed recursive delete (S-1418)", () => {
  it("keeps the pre-image of a file under the directory being removed", async () => {
    const root = await newRoot();
    await mkdir(join(root, ".axiom"), { recursive: true });
    await mkdir(join(root, "sub"), { recursive: true });
    await writeFile(join(root, "sub", "a.txt"), "hello\n", "utf8");
    // The profile `setup init` writes for a repository: undo on.
    await writeFile(
      join(root, ".axiom", "gate-profile.json"),
      JSON.stringify({ undo: true }),
      "utf8",
    );

    const text = claudePayload(root, "rm -rf sub");
    const r = await gateMain(["--stdin", "--format", "claude"], {
      read: { text, timedOut: false, tooLarge: false, bytes: text.length },
    });
    expect(r.exitCode).toBe(0);

    const sessions = await listUndoSessions(root);
    expect(sessions.some((s) => s.session === "s-tree" && s.files > 0)).toBe(true);
  });

  it("does not snapshot when the repository has not turned undo on", async () => {
    const root = await newRoot();
    await mkdir(join(root, "sub"), { recursive: true });
    await writeFile(join(root, "sub", "a.txt"), "hello\n", "utf8");

    const text = claudePayload(root, "rm -rf sub");
    const r = await gateMain(["--stdin", "--format", "claude"], {
      read: { text, timedOut: false, tooLarge: false, bytes: text.length },
    });
    expect(r.exitCode).toBe(0);
    expect(await listUndoSessions(root)).toEqual([]);
  });
});
