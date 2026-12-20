// VENDORED from @codwen/standard src/rename/manifest.mjs — do NOT edit here.
// Regenerate: node scripts/ci/rename/sync.mjs   (fails when it differs from the standard checkout)
// Rename manifests — one file describes ONE rename/rebrand, and it is the single source of truth
// every part of the toolkit reads (census, apply, gate, plan and the pre-commit guard). Because
// they all read the same file, the sweep and the gate can never disagree about what a term means in
// a given context — the failure mode that made hand-greps both slow and wrong.
//
// Shape (all fields but `rewrites` are optional):
//   {
//     "id": "codai-to-codwen",
//     "brand": { "from": "codai", "to": "Codwen" },
//     "rewrites":       [{ "from": "codai", "to": "Codwen" }],   // display copy: the rewrite pairs
//     "keepPatterns":   ["x-codai-", "@codai/", "codai.ro", "CODAI_", "codai-inference"],
//     "skipPaths":      ["plan/", "docs/decisions/", "CHANGELOG"],// records: NEVER touched
//     "recordGlobs":    ["**/*.ledger.jsonl", "docs/CODAI.csv"],  // records, by pattern
//     "generated":      [{ "glob": "packages/sdk/src/generated/**", "command": "pnpm gen" }],
//     "shims":          [{ "kind": "env", "from": "CODAI_FOO", "to": "CODWEN_FOO", "note": "read both one release" }]
//   }
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const RENAME_DIR = ".rename";

const DEFAULTS = {
  id: "rename",
  brand: null,
  rewrites: [],
  keepPatterns: [],
  skipPaths: [],
  recordGlobs: [],
  generated: [],
  shims: [],
};

const ARRAY_FIELDS = ["keepPatterns", "skipPaths", "recordGlobs", "generated", "shims"];

/** Parse + validate a manifest document. Throws with every problem at once (a gate, not a surprise). */
export function validateManifest(doc, source = "<inline>") {
  const m = { ...DEFAULTS, ...doc };
  const errs = [];
  if (!Array.isArray(m.rewrites) || m.rewrites.length === 0) {
    errs.push("`rewrites` must list at least one { from, to } pair");
  } else {
    for (const r of m.rewrites) {
      if (!r || typeof r.from !== "string" || !r.from || typeof r.to !== "string") {
        errs.push(`bad rewrite ${JSON.stringify(r)} — need { from: 'x', to: 'y' }`);
      }
    }
  }
  for (const k of ARRAY_FIELDS)
    if (m[k] && !Array.isArray(m[k])) errs.push(`\`${k}\` must be an array`);
  for (const g of m.generated ?? []) {
    if (!g || typeof g.glob !== "string" || typeof g.command !== "string") {
      errs.push("every `generated` entry needs { glob, command }");
    }
  }
  if (errs.length)
    throw new Error(`rename: invalid manifest at ${source}:\n  - ${errs.join("\n  - ")}`);
  return m;
}

/** Load and validate a manifest from an explicit file path. */
export function loadManifest(file) {
  const abs = resolve(file);
  if (!existsSync(abs)) throw new Error(`rename: no manifest at ${abs}`);
  let doc;
  try {
    doc = JSON.parse(readFileSync(abs, "utf8"));
  } catch (err) {
    throw new Error(`rename: ${abs} is not valid JSON (${err.message})`);
  }
  return validateManifest(doc, abs);
}

/** Resolve a manifest by `id` (or the first one) from `<root>/.rename/*.json`. */
export function findManifest(root, id) {
  const dir = join(root, RENAME_DIR);
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir)
    .filter((n) => n.endsWith(".json") && !n.endsWith(".baseline.json"))
    .map((n) => join(dir, n));
  if (!id) return files[0] ?? null;
  for (const f of files) {
    try {
      if (JSON.parse(readFileSync(f, "utf8")).id === id) return f;
    } catch {
      /* an unparseable manifest is not a match */
    }
  }
  return null;
}

/** The distinct `from` tokens this manifest looks for (as written). */
export function fromTokens(m) {
  return [...new Set(m.rewrites.map((r) => r.from).filter(Boolean))];
}

/** Case-insensitive term -> replacement, used by the census matcher and the rewriter. */
export function rewriteFor(term, m) {
  return m.rewrites.find((r) => r.from.toLowerCase() === term.toLowerCase()) ?? null;
}
