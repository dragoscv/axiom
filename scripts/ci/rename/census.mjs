// VENDORED from @codwen/standard src/rename/census.mjs — do NOT edit here.
// Regenerate: node scripts/ci/rename/sync.mjs   (fails when it differs from the standard checkout)
// Census — one read-only pass over a repository that finds EVERY occurrence of the rename terms,
// classifies each one, and reports them grouped. This is the step agents skip, and skipping it is
// why a rename is slow (grep-file-by-file) and wrong (missed variants, corrupted ids).
//
// It reads files and writes nothing. Its output feeds `plan`, `apply`, `gate` and `lint`.

import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { classifyOccurrence, isProseSurface } from "./classify.mjs";
import { ALWAYS_IGNORE, globToRegExp, normalise } from "./glob.mjs";
import { fromTokens } from "./manifest.mjs";

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const BINARY_EXT =
  /\.(png|jpe?g|gif|webp|ico|pdf|zip|gz|tgz|woff2?|ttf|otf|mp[34]|mov|onnx|bin|so|dll|exe|dylib|wasm|class|jar|apk|aab|keystore|jks|db|sqlite)$/i;

/** Directory names pruned during the walk, derived from the shared ALWAYS_IGNORE set. */
function ignoreDirNames() {
  const names = new Set();
  for (const g of ALWAYS_IGNORE) {
    const m = /^\*\*\/([^/*]+)\/\*\*$/.exec(g);
    if (m) names.add(m[1]);
  }
  names.add(".rename"); // the toolkit's own config + baselines are never display copy
  return names;
}

/** One directory walk, pruning ignored directories by name. */
function walk(root, ignoreDirs, { maxEntries = 200000 } = {}) {
  const out = [];
  const stack = [""];
  let seen = 0;
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = readdirSync(join(root, dir), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (++seen > maxEntries) return out;
      if (e.isDirectory()) {
        if (!ignoreDirs.has(e.name)) stack.push(rel);
      } else if (e.isFile()) {
        out.push(rel);
      }
    }
  }
  return out;
}

/**
 * The project's files as git sees them: tracked plus untracked-but-not-ignored. This is the only
 * correct file set for a display census. A gitignored build artifact (a generated schema, a vendored
 * runtime bundle, a leftover notice) is NOT source and must never enter the ratchet — including it
 * makes the baseline fluctuate with build state, which is exactly how a "may only shrink" ratchet
 * false-fails. Returns null when `root` is not a git work tree, so the caller falls back to `walk`.
 */
function gitProjectFiles(root) {
  try {
    const out = execFileSync(
      "git",
      ["-C", root, "ls-files", "--cached", "--others", "--exclude-standard", "-z"],
      { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] },
    );
    return out.split("\u0000").filter(Boolean);
  } catch {
    return null;
  }
}

/** True when any path segment is a directory name the census prunes (node_modules, dist, …). */
function hasPrunedSegment(rel, ignoreDirs) {
  return rel.split("/").some((seg) => ignoreDirs.has(seg));
}

/** The class of a PATH (record / generated / normal), before any line context is considered. */
export function pathClassOf(path, manifest) {
  for (const g of manifest.generated ?? []) {
    if (globToRegExp(g.glob).test(path)) return "generated";
  }
  for (const skip of manifest.skipPaths ?? []) {
    if (path === skip || path.startsWith(skip)) return "record";
  }
  for (const g of manifest.recordGlobs ?? []) {
    if (globToRegExp(g).test(path)) return "record";
  }
  return "normal";
}

/**
 * Run the census.
 * @param {string} root absolute repo root
 * @param {object} manifest a validated manifest (see manifest.mjs)
 * @returns {{root:string, manifest:object, tokens:string[], occurrences:Array, byClass:object, filesScanned:number, filesSkipped:number}}
 */
export function census(root, manifest) {
  const tokens = fromTokens(manifest).map((t) => t.toLowerCase());
  const ignoreDirs = ignoreDirNames();
  const gitFiles = gitProjectFiles(root);
  const source = gitFiles
    ? gitFiles.filter((p) => !hasPrunedSegment(p, ignoreDirs))
    : walk(root, ignoreDirs);
  const occurrences = [];
  let filesScanned = 0;
  let filesSkipped = 0;
  let processed = 0;

  for (const rel of source) {
    if (++processed % 2000 === 0)
      process.stderr.write(`\rrename census: ${processed} file(s) walked…`);
    if (BINARY_EXT.test(rel)) continue;
    let size = 0;
    try {
      size = statSync(join(root, rel)).size;
    } catch {
      continue;
    }
    if (size > MAX_FILE_BYTES) {
      filesSkipped++;
      continue;
    }
    let text;
    try {
      text = readFileSync(join(root, rel), "utf8");
    } catch {
      continue;
    }
    if (text.indexOf("\u0000") !== -1) continue; // binary that slipped past the extension check
    const lc = text.toLowerCase();
    if (!tokens.some((t) => lc.includes(t))) continue;
    filesScanned++;
    const path = normalise(rel);
    const pathClass = pathClassOf(path, manifest);
    const prose = isProseSurface(path);
    const lines = text.split("\n");
    let inFence = false;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      // Markdown fenced code blocks: a ```/~~~ toggle line. Inside a fence a bare word is CODE, not
      // prose copy — this is why a doc's `const x = new Codai(...)` must not read as display.
      const fenceLine = /^\s*(```|~~~)/.test(line);
      if (fenceLine) inFence = !inFence;
      const inCode = inFence && !fenceLine;
      const lline = line.toLowerCase();
      for (const term of tokens) {
        let at = 0;
        for (;;) {
          const idx = lline.indexOf(term, at);
          if (idx === -1) break;
          const end = idx + term.length;
          occurrences.push({
            path,
            line: i + 1,
            col: idx + 1,
            text: line.slice(idx, end),
            class: classifyOccurrence({
              line,
              start: idx,
              end,
              pathClass,
              keepPatterns: manifest.keepPatterns,
              bareWordIsCopy: prose,
              inCode,
            }),
          });
          at = idx + 1;
        }
      }
    }
  }

  const byClass = { display: 0, ident: 0, record: 0, generated: 0 };
  for (const o of occurrences) byClass[o.class]++;
  occurrences.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line || a.col - b.col);
  return { root, manifest, tokens, occurrences, byClass, filesScanned, filesSkipped };
}

/** Per-file rollup: { path -> { display, ident, record, generated } }. */
export function byFile(censusResult) {
  const map = new Map();
  for (const o of censusResult.occurrences) {
    if (!map.has(o.path)) map.set(o.path, { display: 0, ident: 0, record: 0, generated: 0 });
    map.get(o.path)[o.class]++;
  }
  return map;
}

/** Human-readable census markdown (the artifact a reviewer reads BEFORE any edit). */
export function renderCensusMd(c) {
  const files = byFile(c);
  const rows = [...files.entries()]
    .sort((a, b) => b[1].display - a[1].display || a[0].localeCompare(b[0]))
    .map(([p, n]) => `| \`${p}\` | ${n.display} | ${n.ident} | ${n.record} | ${n.generated} |`);
  const display = c.occurrences.filter((o) => o.class === "display");
  const lines = [
    `# Rename census — ${c.manifest.id}`,
    "",
    `Terms: ${c.tokens.map((t) => `\`${t}\``).join(", ")} · files scanned ${c.filesScanned}` +
      (c.filesSkipped ? ` · skipped >2 MB: ${c.filesSkipped}` : ""),
    "",
    `**Totals:** display ${c.byClass.display} (rewritable) · ident ${c.byClass.ident} (frozen) · ` +
      `record ${c.byClass.record} (never touch) · generated ${c.byClass.generated} (regenerate)`,
    "",
    "## Files",
    "",
    "| file | display | ident | record | generated |",
    "|---|---:|---:|---:|---:|",
    ...rows,
    "",
    `## Display worklist (${display.length})`,
    "",
    ...display.map((o) => `- \`${o.path}:${o.line}:${o.col}\` — ${o.text}`),
    "",
  ];
  return `${lines.join("\n")}\n`;
}
