import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  decisionKey,
  decisionRows,
  formatDecisionTime,
  isConfigured,
  loadDecisions,
  parseDecisionLine,
} from "./decisions.js";

const record = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({
    v: 1,
    decided_at: "2026-11-29T08:12:33.000Z",
    agent_id: "vscode:s1",
    tool: "apply_patch",
    decision: "allow",
    paths: ["a.ts"],
    ...over,
  });

async function tempRoot(): Promise<string> {
  return mkdtemp(join(tmpdir(), "axm-decisions-"));
}

describe("parseDecisionLine", () => {
  it("accepts a well-formed record and keeps rule / code / paths", () => {
    const rec = parseDecisionLine(record({ rule: "path.deny", code: "ERR_CONTAINMENT" }));
    expect(rec).toBeDefined();
    expect(rec?.rule).toBe("path.deny");
    expect(rec?.code).toBe("ERR_CONTAINMENT");
    expect(rec?.decision).toBe("allow");
    expect(rec?.paths).toEqual(["a.ts"]);
  });

  it("skips malformed lines rather than throwing", () => {
    for (const bad of ["", "   ", "{not json", "null", "[]", "42"]) {
      expect(parseDecisionLine(bad)).toBeUndefined();
    }
  });

  it("rejects a line missing the mandatory fields or with an unknown verdict", () => {
    expect(parseDecisionLine(record({ decided_at: undefined }))).toBeUndefined();
    expect(parseDecisionLine(record({ agent_id: undefined }))).toBeUndefined();
    expect(parseDecisionLine(record({ tool: undefined }))).toBeUndefined();
    expect(parseDecisionLine(record({ decision: "maybe" }))).toBeUndefined();
  });
});

describe("loadDecisions", () => {
  it("reads rotated months first, then the current file, skipping bad lines", async () => {
    const root = await tempRoot();
    await mkdir(join(root, ".axiom", "decisions"), { recursive: true });
    await writeFile(
      join(root, ".axiom", "decisions", "2026-10.jsonl"),
      `${record({ decided_at: "2026-10-01T00:00:00.000Z", tool: "old" })}\n`,
    );
    await writeFile(
      join(root, ".axiom", "decisions.jsonl"),
      `${record({ decided_at: "2026-11-29T08:12:33.000Z", tool: "new" })}\n{bad\n`,
    );
    const recs = await loadDecisions(root);
    expect(recs.map((r) => r.tool)).toEqual(["old", "new"]);
  });

  it("a missing journal is an empty list, not an error", async () => {
    expect(await loadDecisions(await tempRoot())).toEqual([]);
  });
});

describe("isConfigured", () => {
  it("is true only when .axiom exists", async () => {
    const root = await tempRoot();
    expect(isConfigured(root)).toBe(false);
    await mkdir(join(root, ".axiom"), { recursive: true });
    expect(isConfigured(root)).toBe(true);
  });
});

describe("decision rows", () => {
  it("decisionKey prefers rule, then code, then the verdict", () => {
    const base = { decided_at: "2026-11-29T00:00:00.000Z", agent_id: "a", tool: "t", paths: [] };
    expect(decisionKey({ ...base, decision: "deny", rule: "path.deny", code: "ERR_X" })).toBe(
      "path.deny",
    );
    expect(decisionKey({ ...base, decision: "deny", code: "ERR_X" })).toBe("ERR_X");
    expect(decisionKey({ ...base, decision: "ask" })).toBe("ask");
  });

  it("formatDecisionTime is a deterministic ASCII UTC stamp", () => {
    expect(formatDecisionTime("2026-11-29T08:12:33.123Z")).toBe("2026-11-29 08:12:33Z");
    expect(formatDecisionTime("nonsense")).toBe("nonsense");
  });

  it("rows are newest first with the rule/code in the label and the tool in the description", () => {
    const older = parseDecisionLine(
      record({ decided_at: "2026-11-28T00:00:00.000Z", rule: "a.old" }),
    );
    const newer = parseDecisionLine(
      record({ decided_at: "2026-11-29T00:00:00.000Z", code: "ERR_NEW" }),
    );
    expect(older).toBeDefined();
    expect(newer).toBeDefined();
    const rows = decisionRows([older!, newer!]);
    expect(rows.map((r) => r.label)).toEqual(["ERR_NEW", "a.old"]);
    expect(rows[0]?.description).toContain("apply_patch");
    expect(rows[0]?.description).toContain("2026-11-29 00:00:00Z");
  });

  it("equal timestamps keep journal order (append-only)", () => {
    const a = parseDecisionLine(record({ rule: "first" }));
    const b = parseDecisionLine(record({ rule: "second" }));
    expect(decisionRows([a!, b!]).map((r) => r.label)).toEqual(["second", "first"]);
  });
});
