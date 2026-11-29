import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  buildCodaiToolsSpec,
  buildToolsSpec,
  renderCodaiToolsSpec,
  renderToolsSpec,
} from "./spec.js";
import { CORE_TOOL_NAMES, TOOL_DEFS, toolsFor } from "./tools.js";

const here = dirname(fileURLToPath(import.meta.url));

describe("spec/tools.json parity", () => {
  it("every tool inputSchema is acyclic and carries items on every array (Gemini/VS Code safe)", () => {
    function walk(node: unknown, path: string): void {
      if (Array.isArray(node)) {
        for (const [idx, child] of node.entries()) walk(child, `${path}[${idx}]`);
        return;
      }
      if (!node || typeof node !== "object") return;
      const rec = node as Record<string, unknown>;
      expect(rec, path).not.toHaveProperty("$ref");
      expect(rec, path).not.toHaveProperty("$defs");
      if (rec.type === "array") {
        expect(rec, `${path} array must define items`).toHaveProperty("items");
      }
      for (const [k, v] of Object.entries(rec)) walk(v, `${path}.${k}`);
    }
    for (const entry of buildToolsSpec()) {
      walk(entry.inputSchema, entry.name);
    }
  });

  it("committed spec equals a fresh generation from TOOL_DEFS", () => {
    const committed = readFileSync(join(here, "..", "spec", "tools.json"), "utf8");
    expect(committed).toBe(renderToolsSpec());
  });

  it("committed spec/codai-tools.json equals a fresh generation (codai tools-v2.json shape)", () => {
    const committed = readFileSync(join(here, "..", "spec", "codai-tools.json"), "utf8");
    expect(committed).toBe(renderCodaiToolsSpec());
  });

  it("codai-tools.json entries carry exactly codai's fields with the registry risk", () => {
    const spec = buildCodaiToolsSpec();
    expect(spec.tools).toHaveLength(TOOL_DEFS.length);
    for (const [i, e] of spec.tools.entries()) {
      const def = TOOL_DEFS[i];
      expect(Object.keys(e).sort()).toEqual([
        "description",
        "name",
        "parameters",
        "risk",
        "toolset",
      ]);
      expect(e.name).toBe(def?.name);
      expect(e.risk).toBe(def?.riskClass);
      expect(e.toolset).toBe(CORE_TOOL_NAMES.includes(e.name) ? "core" : "full");
      expect(e.parameters).not.toHaveProperty("$schema");
      expect(e.parameters.type).toBe("object");
    }
    const risk = Object.fromEntries(spec.tools.map((t) => [t.name, t.risk]));
    expect(risk.axiom_apply).toBe("SENSITIVE");
    expect(risk.axiom_rollback).toBe("SENSITIVE");
    expect(risk.axiom_plan_compile).toBe("ACT");
    // MC-13: these three PERSIST (a report, a background task's report, staging) under <root>/.axiom/,
    // so they are ACT under the spec's definition of read-only ("does not modify its environment").
    expect(risk.axiom_check).toBe("ACT");
    expect(risk.axiom_apply_dry_run).toBe("ACT");
    expect(risk.axiom_check_start).toBe("ACT");
    // Polling a task reads; cancel and the plan session mutate server state (ACT).
    expect(risk.axiom_task_get).toBe("READ");
    expect(risk.axiom_task_cancel).toBe("ACT");
    expect(risk.axiom_plan_begin).toBe("ACT");
    expect(risk.axiom_plan_add).toBe("ACT");
    expect(risk.axiom_plan_seal).toBe("ACT");
    // S-706: status snapshot never takes the lock
    expect(risk.axiom_status).toBe("READ");
    // one-tool write: preview + confirm, writes the tree
    expect(risk.axiom_write).toBe("SENSITIVE");
  });

  it("tools.json marks exactly the 6 core tools `toolset: core`, every other one `full`", () => {
    const spec = buildToolsSpec();
    expect(spec).toHaveLength(TOOL_DEFS.length);
    const core = spec.filter((t) => t.toolset === "core").map((t) => t.name);
    expect(core.sort()).toEqual([...CORE_TOOL_NAMES].sort());
    expect(core).toHaveLength(6);
    expect(spec.filter((t) => t.toolset === "full")).toHaveLength(TOOL_DEFS.length - 6);
    expect(
      toolsFor("core")
        .map((t) => t.name)
        .sort(),
    ).toEqual(core.sort());
    expect(toolsFor("full")).toHaveLength(TOOL_DEFS.length);
    // every core name is a registered tool (no typo can shrink the default set silently)
    for (const n of CORE_TOOL_NAMES)
      expect(
        TOOL_DEFS.some((t) => t.name === n),
        n,
      ).toBe(true);
  });

  it("riskClass follows annotations; names are unique and snake_case", () => {
    const names = new Set<string>();
    for (const t of TOOL_DEFS) {
      expect(t.name).toMatch(/^axiom_[a-z_]+$/);
      expect(names.has(t.name)).toBe(false);
      names.add(t.name);
      if (t.annotations.readOnlyHint) expect(t.riskClass).toBe("READ");
      else if (t.annotations.destructiveHint) expect(t.riskClass).toBe("SENSITIVE");
      else expect(t.riskClass).toBe("ACT");
    }
    expect(TOOL_DEFS.map((t) => t.name).sort()).toEqual([
      "axiom_apply",
      "axiom_apply_dry_run",
      "axiom_axm_parse",
      "axiom_check",
      "axiom_check_start",
      "axiom_manifest_diff",
      "axiom_manifest_verify",
      "axiom_plan_add",
      "axiom_plan_begin",
      "axiom_plan_compile",
      "axiom_plan_seal",
      "axiom_plan_validate",
      "axiom_repo_snapshot",
      "axiom_rollback",
      "axiom_roots_list",
      "axiom_status",
      "axiom_task_cancel",
      "axiom_task_get",
      "axiom_write",
    ]);
  });
});

describe("stdout cleanliness guard", () => {
  it("no console.log / process.stdout.write in src outside cli.ts / cli-main.ts / sea.ts", () => {
    // `sea.ts` is the single-executable entry (D-27): the same dispatch as `cli.ts`.
    const entries = new Set(["cli.ts", "cli-main.ts", "sea.ts"]);
    const offenders: string[] = [];
    for (const f of readdirSync(here)) {
      if (!f.endsWith(".ts") || entries.has(f) || f.endsWith(".test.ts")) continue;
      const text = readFileSync(join(here, f), "utf8");
      if (/console\.log\(|process\.stdout\.write\(/.test(text)) offenders.push(f);
    }
    expect(offenders).toEqual([]);
  });
});
