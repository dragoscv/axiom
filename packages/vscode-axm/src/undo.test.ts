import { describe, expect, it } from "vitest";
import {
  formatUndoResult,
  journalSessionsArgs,
  journalUndoArgs,
  parseUndoSessions,
  sessionDetail,
  sessionLabel,
} from "./undo.js";

const session = {
  session: "claude:abc123",
  agentId: "claude",
  first: "2026-11-29T08:00:00.000Z",
  last: "2026-11-29T08:12:33.000Z",
  files: 3,
};

describe("CLI argument vectors", () => {
  it("journal sessions lists with --json for a root", () => {
    expect(journalSessionsArgs("/r")).toEqual(["journal", "sessions", "--json", "--root", "/r"]);
  });

  it("journal undo names the session and the root", () => {
    expect(journalUndoArgs("/r", "claude:abc")).toEqual([
      "journal",
      "undo",
      "--session",
      "claude:abc",
      "--root",
      "/r",
    ]);
  });

  it("journal undo adds --dry-run only when asked", () => {
    expect(journalUndoArgs("/r", "s", true)).toContain("--dry-run");
    expect(journalUndoArgs("/r", "s", false)).not.toContain("--dry-run");
  });
});

describe("parseUndoSessions", () => {
  it("reads the { root, sessions } envelope and a bare array", () => {
    expect(parseUndoSessions({ root: "/r", sessions: [session] })).toEqual([session]);
    expect(parseUndoSessions([session])).toEqual([session]);
  });

  it("skips malformed rows and non-objects", () => {
    const rows = parseUndoSessions({
      sessions: [session, null, { session: "x" }, "nope", { ...session, files: "many" }],
    });
    expect(rows).toHaveLength(2);
    expect(rows[1]?.files).toBe(0);
  });

  it("an unknown shape is an empty list", () => {
    for (const bad of [undefined, null, "x", 42, {}]) expect(parseUndoSessions(bad)).toEqual([]);
  });
});

describe("rendering", () => {
  it("sessionLabel shows the id, the file count and an ASCII UTC time", () => {
    expect(sessionLabel(session)).toBe("claude:abc123  (3 file(s), 2026-11-29 08:12Z)");
  });

  it("sessionDetail is the agent id", () => {
    expect(sessionDetail(session)).toBe("claude");
  });

  it("formatUndoResult names the verb and the counts", () => {
    expect(formatUndoResult({ restored: 4, conflicts: 1 })).toBe(
      "restored 4 path(s), 1 conflict(s)",
    );
    expect(formatUndoResult({ restored: 2, conflicts: 0, dryRun: true })).toBe(
      "would restore 2 path(s), 0 conflict(s)",
    );
    expect(formatUndoResult({ nope: true })).toBeUndefined();
  });
});
