#!/usr/bin/env node
/**
 * check-no-ref-on-wire — what the MCP wire contract may not contain.
 *
 * An INPUT schema must be self-contained: no `$ref`, no `$defs`. A client reads the input
 * schema to build a call, Gemini rejects a self-referential `$defs` loop and VS Code unrolls a
 * `$ref` array into `{ "type": "array" }` with no `items`, which the API answers with a 400.
 * A previous fix had to flatten exactly that shape out of `axiom_plan_begin`, so this is the
 * regression it guards. `codai-tools.json` carries the same shape under `parameters`.
 *
 * No schema anywhere may declare `"type": "array"` without a sibling `items`, and no `$ref` may
 * point at something that does not exist in its own document.
 *
 * An OUTPUT schema is different: a genuinely recursive type (the `axiom_axm_parse` AST) has no
 * other JSON Schema spelling, and no client has been shown to read it. Reuse is not an excuse
 * though — `toolJsonSchema` renders with `reused: "inline"`, so the only `$defs` left in the tree
 * are the recursive ones, and the guard prints them as an accepted exception instead of a pass.
 *
 * Reads `packages/mcp/spec/tools.json` and `packages/mcp/spec/codai-tools.json`.
 * `--file <path>` points the guard at a single fixture instead (used by its test).
 */
import { join } from "node:path";
import { exists, REPO_ROOT, readText, rel, report, STRICT } from "./_guard-lib.mjs";

const REAL = [
  join(REPO_ROOT, "packages", "mcp", "spec", "tools.json"),
  join(REPO_ROOT, "packages", "mcp", "spec", "codai-tools.json"),
];

const argv = process.argv.slice(2);
const fileFlag = argv.indexOf("--file");
let explicit = null;
let targets = REAL;
if (fileFlag !== -1) {
  explicit = argv[fileFlag + 1];
  if (!explicit || explicit.startsWith("-")) {
    report("no-ref-on-wire", ["--file requires a path argument"]);
  }
  targets = [explicit];
}

/** Join a JSON path with one segment: `.key` for keys, `[i]`/name appended bare for arrays. */
function appendSeg(path, seg) {
  if (!path) return seg;
  return seg.startsWith("[") ? `${path}${seg}` : `${path}.${seg}`;
}

function isObj(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/** Follow a local `#/$defs/a/b` pointer inside one schema document. */
function resolves(ref, root) {
  if (typeof ref !== "string" || !ref.startsWith("#/")) return false;
  let cur = root;
  for (const raw of ref.slice(2).split("/")) {
    const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (!isObj(cur) && !Array.isArray(cur)) return false;
    if (!(key in cur)) return false;
    cur = cur[key];
  }
  return true;
}

/**
 * A schema is never allowed to declare an array without `items` (the shape VS Code produced from
 * a `$ref`, which the client answers with a 400), and a `$ref` that resolves to nothing in its own
 * document is broken everywhere. `$ref`/`$defs` themselves are judged per position by the caller.
 */
function scanStructural(node, path, root, problems) {
  if (Array.isArray(node)) {
    node.forEach((el, i) => {
      const named = isObj(el) && typeof el.name === "string";
      scanStructural(el, appendSeg(path, named ? el.name : `[${i}]`), root, problems);
    });
    return;
  }
  if (!isObj(node)) return;
  if (node.type === "array" && !("items" in node)) {
    problems.push(`${path}: "type":"array" without a sibling "items" key`);
  }
  if (node.$ref !== undefined && !resolves(node.$ref, root)) {
    problems.push(`${path}: $ref ${String(node.$ref)} resolves to nothing in this schema`);
  }
  for (const [key, value] of Object.entries(node)) {
    scanStructural(value, appendSeg(path, key), root, problems);
  }
}

/** Count the `$ref` / `$defs` keys below a node. */
function countRefs(node, acc = { refs: 0, defs: 0 }) {
  if (Array.isArray(node)) {
    for (const el of node) countRefs(el, acc);
    return acc;
  }
  if (!isObj(node)) return acc;
  for (const [key, value] of Object.entries(node)) {
    if (key === "$ref") acc.refs += 1;
    else if (key === "$defs") acc.defs += 1;
    countRefs(value, acc);
  }
  return acc;
}

/** The tool entries of either committed spec shape. */
function toolEntries(data) {
  if (Array.isArray(data)) return data;
  if (isObj(data) && Array.isArray(data.tools)) return data.tools;
  return [];
}

const problems = [];
const recursive = [];
let files = 0;
for (const target of targets) {
  const label = explicit ? target : rel(target);
  if (!exists(target)) {
    if (explicit) problems.push(`${target}: file not found`);
    else if (STRICT) problems.push(`${label}: missing`);
    continue;
  }
  let data;
  try {
    data = JSON.parse(readText(target));
  } catch (err) {
    problems.push(`${label}: invalid JSON (${err.message})`);
    continue;
  }
  files++;
  const entries = toolEntries(data);
  if (entries.length === 0) {
    // A fixture (or a shape we do not recognise): judge the whole document strictly.
    scanStructural(data, label, data, problems);
    const c = countRefs(data);
    if (c.refs > 0 || c.defs > 0) {
      problems.push(`${label}: $ref/$defs outside a recognised tool entry`);
    }
    continue;
  }
  for (const entry of entries) {
    const name = typeof entry.name === "string" ? entry.name : "(unnamed)";
    // An INPUT schema must be self-contained: this is the path that produced a client 400.
    for (const label2 of ["inputSchema", "parameters"]) {
      const schema = entry[label2];
      if (schema === undefined) continue;
      const p = [];
      scanStructural(schema, `${name}.${label2}`, schema, p);
      const c = countRefs(schema);
      if (c.refs > 0 || c.defs > 0) {
        p.push(`${name}.${label2}: $ref/$defs in an INPUT schema`);
      }
      problems.push(...p);
    }
    // An OUTPUT schema may carry `$defs` ONLY to express a genuinely recursive type (an AST):
    // JSON Schema has no other way to say it, and no client has been shown to read it.
    if (entry.outputSchema !== undefined) {
      const p = [];
      scanStructural(entry.outputSchema, `${name}.outputSchema`, entry.outputSchema, p);
      problems.push(...p);
      const c = countRefs(entry.outputSchema);
      if (c.refs > 0 || c.defs > 0) recursive.push(`${name} (${c.refs} $ref, ${c.defs} $defs)`);
    }
  }
}

report("no-ref-on-wire", problems, {
  notes: [
    `${files} files scanned; no input schema carries $ref/$defs and no array lacks items`,
    ...(recursive.length === 0
      ? ["no output schema needed $defs"]
      : [`recursive OUTPUT schemas (allowed): ${recursive.join(", ")}`]),
  ],
  skipped: files === 0 && problems.length === 0,
  stats: { files },
});
