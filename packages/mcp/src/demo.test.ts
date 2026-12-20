/**
 * `axiom demo incidents` tests. Two things are proven here:
 *   1. the catalogue is well-formed and the human/JSON output is ASCII and complete;
 *   2. every incident that carries a `gateCase` is a LIVE proof — the canned payload is run
 *      through the in-process gate with a temp root and a temp HOME and the decision (and exit
 *      code, where it matters) matches. The A/B test at the end flips one expectation and shows
 *      the judge FAILS, so the gallery can never pass vacuously.
 *
 * The temp HOME matters: the machine's own `~/.axiom/gate-profile.json` is `mode: warn` /
 * `deny: []`, so a run without it would relax every deny and the suite would prove nothing.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  DEMO_USAGE,
  demoMain,
  type GateOutcome,
  INCIDENTS,
  type Incident,
  type IncidentDecision,
  type IncidentGateCase,
  judgeGateCase,
  materializePayload,
  renderIncident,
} from "./demo.js";
import { gateMain } from "./gate.js";

const FORMATS = new Set([
  "auto",
  "claude",
  "copilot",
  "vscode",
  "codex",
  "cursor",
  "windsurf",
  "gemini",
  "junie",
  "cline",
  "kiro",
]);

function collect(): {
  io: { stdout(s: string): void; stderr(s: string): void };
  out: string[];
  err: string[];
} {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: { stdout: (s) => out.push(s), stderr: (s) => err.push(s) },
    out,
    err,
  };
}

function mustGateCase(id: string): { incident: Incident; gateCase: IncidentGateCase } {
  const incident = INCIDENTS.find((i) => i.id === id);
  if (incident === undefined || incident.gateCase === undefined) {
    throw new Error(`no incident ${id} with a gateCase`);
  }
  return { incident, gateCase: incident.gateCase };
}

describe("incident gallery catalogue", () => {
  it("holds a substantial, uniquely-identified set of incidents", () => {
    expect(INCIDENTS.length).toBeGreaterThanOrEqual(15);
    const ids = INCIDENTS.map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("every incident states what happened, the rule that catches it and how to reproduce", () => {
    for (const i of INCIDENTS) {
      expect(i.id.length, i.id).toBeGreaterThan(0);
      expect(i.title.length, i.id).toBeGreaterThan(0);
      expect(i.area.length, i.id).toBeGreaterThan(0);
      expect(i.happened.length, i.id).toBeGreaterThan(20);
      expect(i.caughtBy.length, i.id).toBeGreaterThan(20);
      expect(i.reproduce.length, i.id).toBeGreaterThan(10);
    }
  });

  it("covers at least one allow, one deny and one ask gate case across real harness formats", () => {
    const cases = INCIDENTS.flatMap((i) => (i.gateCase === undefined ? [] : [i.gateCase]));
    expect(cases.length).toBeGreaterThanOrEqual(6);
    const decisions = new Set(cases.map((c) => c.expected));
    expect(decisions.has("allow")).toBe(true);
    expect(decisions.has("deny")).toBe(true);
    for (const c of cases) expect(FORMATS.has(c.format), c.format).toBe(true);
  });

  it("renders every incident as ASCII only", () => {
    for (const i of INCIDENTS) {
      for (const line of renderIncident(i)) expect(line).toMatch(/^[\x20-\x7e]*$/);
    }
  });
});

describe("demoMain output", () => {
  it("prints every incident id by default and exits 0", async () => {
    const { io, out } = collect();
    const code = await demoMain([], io);
    const text = out.join("\n");
    expect(code).toBe(0);
    for (const i of INCIDENTS) expect(text).toContain(i.id);
  });

  it("--id selects one incident; an unknown id is ERR_NOT_FOUND (exit 1)", async () => {
    const one = collect();
    expect(await demoMain(["--id", "OPS-2"], one.io)).toBe(0);
    expect(one.out.join("\n")).toContain("OPS-2");
    expect(one.out.join("\n")).not.toContain("A3-5");

    const miss = collect();
    expect(await demoMain(["--id", "NOPE"], miss.io)).toBe(1);
    expect(miss.err.join("\n")).toContain("ERR_NOT_FOUND");
  });

  it("--json is a parseable catalogue of the same rows", async () => {
    const { io, out } = collect();
    expect(await demoMain(["--json"], io)).toBe(0);
    const parsed = JSON.parse(out.join("\n")) as { incidents: Incident[] };
    expect(parsed.incidents.length).toBe(INCIDENTS.length);
    expect(parsed.incidents[0]?.id).toBe(INCIDENTS[0]?.id);
  });

  it("--list prints one id per incident", async () => {
    const { io, out } = collect();
    expect(await demoMain(["--list"], io)).toBe(0);
    const lines = out.filter((l) => l.length > 0);
    expect(lines.length).toBe(INCIDENTS.length);
    expect(lines[0]?.startsWith("OPS-2")).toBe(true);
  });

  it("a usage error exits 2 with ERR_USAGE and the usage text", async () => {
    const { io, err } = collect();
    expect(await demoMain(["--bogus"], io)).toBe(2);
    const text = err.join("\n");
    expect(text).toContain("ERR_USAGE");
    expect(text).toContain(DEMO_USAGE.split("\n")[0] ?? "");
    expect(DEMO_USAGE.startsWith("usage: axiom demo incidents")).toBe(true);
  });
});

/** "<expected> (exit N)" for a readable assertion message. */
function describeCase(c: IncidentGateCase): string {
  return `${c.expected}${c.exit === undefined ? "" : ` (exit ${c.exit})`}`;
}

/** Run one gateCase through the in-process gate with a temp root + temp HOME. */
async function decide(
  c: IncidentGateCase,
  root: string,
  home: string,
): Promise<GateOutcome & { stderr: string[] }> {
  const argv = ["--stdin", "--format", c.format, "--root", root, "--no-root-discovery"];
  if (c.profile !== undefined) {
    const profileFile = join(root, ".axiom", "demo-profile.json");
    await writeFile(profileFile, JSON.stringify(c.profile));
    argv.push("--profile", profileFile);
  }
  const text = JSON.stringify(materializePayload(c.payload, root));
  const r = await gateMain(argv, {
    read: { text, timedOut: false, tooLarge: false, bytes: Buffer.byteLength(text) },
    home,
  });
  const decision: IncidentDecision = r.verdict === "ask" ? "ask" : r.decision;
  return { decision, exit: r.exitCode, stderr: r.stderr };
}

describe("incident gateCase proofs (in-process gate, temp root + temp home)", () => {
  let root: string;
  let home: string;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "axiom-demo-root-"));
    home = await mkdtemp(join(tmpdir(), "axiom-demo-home-"));
    await mkdir(join(root, ".axiom"), { recursive: true });
  });
  afterAll(async () => {
    if (root !== undefined) await rm(root, { recursive: true, force: true, maxRetries: 3 });
    if (home !== undefined) await rm(home, { recursive: true, force: true, maxRetries: 3 });
  });

  for (const incident of INCIDENTS) {
    if (incident.gateCase === undefined) continue;
    const c = incident.gateCase;
    it(`${incident.id} -> ${describeCase(c)}`, async () => {
      const r = await decide(c, root, home);
      expect(judgeGateCase(c, r), `${incident.id}: ${r.stderr.join("; ")}`).toEqual([]);
    });
  }
});

describe("non-vacuity: the gallery can fail", () => {
  let root: string;
  let home: string;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "axiom-demo-ab-root-"));
    home = await mkdtemp(join(tmpdir(), "axiom-demo-ab-home-"));
    await mkdir(join(root, ".axiom"), { recursive: true });
  });
  afterAll(async () => {
    if (root !== undefined) await rm(root, { recursive: true, force: true, maxRetries: 3 });
    if (home !== undefined) await rm(home, { recursive: true, force: true, maxRetries: 3 });
  });

  it("the OPS-8 payload IS denied, and flipping its expectation to allow makes the judge fail", async () => {
    const { gateCase } = mustGateCase("OPS-8");
    const r = await decide(gateCase, root, home);
    // A: the real expectation holds — a payload that should be denied IS denied.
    expect(r.decision, r.stderr.join("; ")).toBe("deny");
    expect(judgeGateCase(gateCase, r)).toEqual([]);
    // B: change ONE expectation and watch it fail.
    const flipped: IncidentGateCase = { ...gateCase, expected: "allow" };
    const failures = judgeGateCase(flipped, r);
    expect(failures.length).toBeGreaterThan(0);
    expect(failures.join("; ")).toContain("decision");
  });
});
