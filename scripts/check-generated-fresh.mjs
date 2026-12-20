#!/usr/bin/env node
/**
 * check-generated-fresh - the committed generated artefacts are current versus their generators,
 * AND the byte-exact check that keeps them current still exists.
 *
 * Two of the artefacts are already byte-checked elsewhere, and this guard does NOT duplicate
 * those comparisons (the S-1428 brief is explicit: "if covered, say so instead of adding a
 * duplicate"):
 *
 *   - `packages/schema/schemas/*.json`  ->  `scripts/check-schema-json-fresh.mjs` re-runs the
 *     emitter into a temp dir and diffs every file byte for byte.
 *   - `packages/mcp/spec/tools.json` (and `codai-tools.json`)  ->  `packages/mcp/src/tools-spec.test.ts`
 *     asserts `committed === renderToolsSpec()` / `renderCodaiToolsSpec()`.
 *
 * What is NOT covered is their own survival: nothing fails when the schema guard is renamed away,
 * when the spec test loses its `toBe(render...)` assertions, or when a committed artefact is
 * emptied. This guard pins exactly that - the wiring, the coverage and the artefact shape - so a
 * "fresh" check cannot be deleted and leave a silently stale tree. It is dependency-free.
 *
 * Non-vacuous: `--self-test` audits an in-memory IO with fixtures that MUST fail (a missing
 * coverage guard, a removed assertion, an empty artefact) and proves they are reported.
 *
 * Usage: node scripts/check-generated-fresh.mjs [--self-test] [--json] [--strict]
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { args, REPO_ROOT, report } from "./_guard-lib.mjs";

const NAME = "generated-fresh";

/** Real filesystem IO, repo-relative paths. */
const fsIo = {
  exists: (p) => {
    try {
      statSync(join(REPO_ROOT, p));
      return true;
    } catch {
      return false;
    }
  },
  read: (p) => readFileSync(join(REPO_ROOT, p), "utf8"),
  list: (p) => {
    try {
      return readdirSync(join(REPO_ROOT, p));
    } catch {
      return [];
    }
  },
};

const SCHEMA_DIR = "packages/schema/schemas";
const SPEC_DIR = "packages/mcp/spec";
/** The byte-exact freshness coverages this guard keeps alive (label -> [artefact, checker]). */
const COVERAGE = [
  {
    label: "schema/*.json",
    byteCheck: "scripts/check-schema-json-fresh.mjs",
    gen: "packages/schema/scripts/emit-json-schema.ts",
  },
  {
    label: "spec/tools.json",
    byteCheck: "packages/mcp/src/tools-spec.test.ts",
    gen: "packages/mcp/scripts/gen-tools-json.ts",
  },
];

/**
 * Audit one IO. Returns problem strings. @param {{exists:(p:string)=>boolean, read:(p:string)=>string, list:(p:string)=>string[]}} io
 */
export function audit(io) {
  const problems = [];

  const schemas = io.list(SCHEMA_DIR).filter((f) => f.endsWith(".json"));
  if (schemas.length === 0) {
    problems.push(`${SCHEMA_DIR} has no *.json - the schema freshness check would be vacuous`);
  }
  for (const f of schemas) {
    try {
      JSON.parse(io.read(`${SCHEMA_DIR}/${f}`));
    } catch (e) {
      problems.push(`${SCHEMA_DIR}/${f}: invalid JSON (${e.message})`);
    }
  }

  for (const spec of ["tools.json", "codai-tools.json"]) {
    const p = `${SPEC_DIR}/${spec}`;
    if (!io.exists(p)) {
      problems.push(`${p} is missing - the committed spec is the toolset of record`);
      continue;
    }
    let doc;
    try {
      doc = JSON.parse(io.read(p));
    } catch (e) {
      problems.push(`${p}: invalid JSON (${e.message})`);
      continue;
    }
    const tools = Array.isArray(doc) ? doc : doc?.tools;
    if (!Array.isArray(tools) || tools.length === 0) {
      problems.push(`${p}: no tools - an empty spec cannot be "fresh"`);
    }
  }

  // The byte-exact freshness coverage must exist: the checker, its generator, and (for the spec)
  // the regeneration assertions themselves.
  for (const { label, byteCheck, gen } of COVERAGE) {
    if (!io.exists(byteCheck)) {
      problems.push(`${label}: ${byteCheck} is gone - freshness is no longer byte-checked`);
    }
    if (!io.exists(gen)) {
      problems.push(`${label}: generator ${gen} is gone - there is nothing to be fresh against`);
    }
  }
  const specTest = io.exists("packages/mcp/src/tools-spec.test.ts")
    ? io.read("packages/mcp/src/tools-spec.test.ts")
    : "";
  if (
    !/readFileSync\([^)]*spec[^)]*tools\.json/.test(specTest) ||
    !/toBe\(renderToolsSpec\(\)\)/.test(specTest)
  ) {
    problems.push(
      "tools-spec.test.ts no longer asserts committed tools.json === renderToolsSpec()",
    );
  }
  if (!/codai-tools\.json/.test(specTest) || !/toBe\(renderCodaiToolsSpec\(\)\)/.test(specTest)) {
    problems.push(
      "tools-spec.test.ts no longer asserts committed codai-tools.json === renderCodaiToolsSpec()",
    );
  }

  return problems;
}

/** In-memory IO over a `{ path: content }` map; a path is "present" iff it is a key. */
function memIo(files) {
  return {
    exists: (p) => Object.hasOwn(files, p),
    read: (p) => files[p] ?? "",
    list: (dir) => {
      const prefix = `${dir}/`;
      return Object.keys(files)
        .filter((k) => k.startsWith(prefix) && !k.slice(prefix.length).includes("/"))
        .map((k) => k.slice(prefix.length));
    },
  };
}

/** A minimal file set that passes every check. */
function goodTree() {
  const spec = JSON.stringify({ tools: [{ name: "axiom_check" }] });
  return {
    [`${SCHEMA_DIR}/plan.schema.json`]: JSON.stringify({ type: "object" }),
    [`${SPEC_DIR}/tools.json`]: spec,
    [`${SPEC_DIR}/codai-tools.json`]: spec,
    "scripts/check-schema-json-fresh.mjs": "// byte-exact schema diff",
    "packages/schema/scripts/emit-json-schema.ts": "// emitter",
    "packages/mcp/scripts/gen-tools-json.ts": "// generator",
    "packages/mcp/src/tools-spec.test.ts": [
      'readFileSync(join(here, "..", "spec", "tools.json"), "utf8")',
      "expect(committed).toBe(renderToolsSpec());",
      'readFileSync(join(here, "..", "spec", "codai-tools.json"), "utf8")',
      "expect(committed).toBe(renderCodaiToolsSpec());",
    ].join("\n"),
  };
}

function selfTest() {
  const fail = [];
  const cases = [
    ["good tree", goodTree(), 0],
    ["empty schema dir", { ...goodTree(), [`${SCHEMA_DIR}/plan.schema.json`]: undefined }, 1],
    [
      "missing spec",
      Object.fromEntries(
        Object.entries(goodTree()).filter(([k]) => k !== `${SPEC_DIR}/tools.json`),
      ),
      1,
    ],
    [
      "removed spec assertion",
      {
        ...goodTree(),
        "packages/mcp/src/tools-spec.test.ts": "// barely a test",
      },
      1,
    ],
    [
      "schema guard deleted",
      Object.fromEntries(
        Object.entries(goodTree()).filter(([k]) => k !== "scripts/check-schema-json-fresh.mjs"),
      ),
      1,
    ],
  ];
  for (const [label, files, wantAtLeast] of cases) {
    const clean = Object.fromEntries(Object.entries(files).filter(([, v]) => v !== undefined));
    const got = audit(memIo(clean)).length;
    if (wantAtLeast === 0 ? got !== 0 : got < wantAtLeast) {
      fail.push(
        `case "${label}": ${got} problems, want ${wantAtLeast === 0 ? "0" : `>= ${wantAtLeast}`}`,
      );
    }
  }
  return fail;
}

if (args.has("--self-test")) {
  report(
    NAME,
    selfTest().map((b) => `self-test: ${b}`),
    { notes: ["self-test"] },
  );
}

const problems = selfTest().map((b) => `self-test: ${b}`);
problems.push(...audit(fsIo));

report(NAME, problems, {
  notes: [
    "schema byte-freshness: check-schema-json-fresh.mjs; spec byte-freshness: tools-spec.test.ts (not duplicated here)",
    `self-test ${problems.some((p) => p.startsWith("self-test")) ? "FAILED" : "passed"}`,
  ],
});
