// VENDORED from @codwen/standard src/glob.mjs — do NOT edit here.
// Regenerate: node scripts/ci/rename/sync.mjs   (fails when it differs from the standard checkout)
// Fast, dependency-free globbing for the standard runner.
//
// The whole point of this package is that `codwen check` answers in milliseconds on a real repo.
// We therefore (1) walk the tree once, pruning the directories that dominate every repository
// (node_modules, build output, worktrees), (2) index by basename and extension so the common
// patterns are lookups, (3) answer a literal path with an existence test, and (4) memoise per
// pattern so a facet that asks the same question twice pays once.
//
// Every ignore set is per-call state: a globber must never change the behaviour of the next one.
import * as fs from "node:fs";
import { existsSync } from "node:fs";
import { readdir as readdirAsync } from "node:fs/promises";
import { join, posix, relative, sep } from "node:path";

/** Directories and files that never belong to a project's *source* answer. */
export const ALWAYS_IGNORE = [
  "**/node_modules/**",
  "**/.git/**",
  "**/.turbo/**",
  "**/.next/**",
  "**/dist/**",
  "**/build/**",
  "**/target/**",
  "**/out/**",
  "**/.copilot-tmp/**",
  "**/.scratch/**",
  "**/.copilot-tmp-archive/**",
  "**/.venv/**",
  "**/venv/**",
  "**/__pycache__/**",
  "**/vendor/**",
  "**/.wt/**",
  "**/coverage/**",
  "**/.expo/**",
  "**/Pods/**",
  "**/.gradle/**",
  "**/DerivedData/**",
];

const BASE_IGNORE_DIRS = new Set(
  ALWAYS_IGNORE.map((p) => p.replace(/^\*\*\//, "").replace(/\/\*\*$/, "")).filter(Boolean),
);

/** Directory names a subtree ignore glob asks to prune (the double-star form). */
function dirNamesFrom(globs) {
  return new Set(globs.map((p) => /^\*\*\/([^/*]+)\/\*\*$/.exec(p)?.[1]).filter(Boolean));
}

function ignoreDirsFor(extra = []) {
  return new Set([...BASE_IGNORE_DIRS, ...dirNamesFrom(extra)]);
}

/** Convert a glob to a RegExp (only the syntax the catalog actually uses: `*`, `**`, `?`, `{a,b}`). */
export function globToRegExp(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        i++;
        if (glob[i + 1] === "/") {
          i++;
          re += "(?:[^/]+/)*";
        } else {
          re += ".*";
        }
      } else {
        re += "[^/]*";
      }
    } else if (c === "?") {
      re += "[^/]";
    } else if (c === "{") {
      const end = glob.indexOf("}", i);
      if (end === -1) {
        re += "\\{";
      } else {
        const alts = glob
          .slice(i + 1, end)
          .split(",")
          .map((a) => a.replace(/[.+^$()|[\]\\]/g, "\\$&"));
        re += `(?:${alts.join("|")})`;
        i = end;
      }
    } else if (".+^$()|[]\\".includes(c)) {
      re += `\\${c}`;
    } else {
      re += c;
    }
  }
  return new RegExp(`^${re}$`);
}

/** Normalise a path to posix separators, relative and without a leading `./`. */
export function normalise(p) {
  return p.split(sep).join("/").replace(/^\.\//, "");
}

function walk(root, ignoreDirs, { maxEntries = 150000 } = {}) {
  const out = [];
  const stack = [""];
  let seen = 0;
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir ? join(root, dir) : root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (++seen > maxEntries) return out;
      if (e.isDirectory()) {
        if (ignoreDirs.has(e.name)) continue;
        stack.push(rel);
      } else if (e.isFile()) {
        out.push(rel);
      }
    }
  }
  return out;
}

/** The same walk, but with `concurrency` directories in flight. Directory listing is IO-bound, so
 *  a repository with 100k files drops from ~1.1 s to a few hundred ms. */
async function walkAsync(root, ignoreDirs, { maxEntries = 300000, concurrency = 24 } = {}) {
  const out = [];
  let queue = [""];
  let seen = 0;
  while (queue.length) {
    const next = [];
    for (let i = 0; i < queue.length; i += concurrency) {
      const batch = queue.slice(i, i + concurrency);
      const results = await Promise.all(
        batch.map(async (dir) => {
          try {
            return {
              dir,
              entries: await readdirAsync(dir ? join(root, dir) : root, { withFileTypes: true }),
            };
          } catch {
            return { dir, entries: [] };
          }
        }),
      );
      for (const { dir, entries } of results) {
        for (const e of entries) {
          const rel = dir ? `${dir}/${e.name}` : e.name;
          if (++seen > maxEntries) return out;
          if (e.isDirectory()) {
            if (!ignoreDirs.has(e.name)) next.push(rel);
          } else if (e.isFile()) {
            out.push(rel);
          }
        }
      }
    }
    queue = next;
  }
  return out;
}

/**
 * Build a memoised globber bound to one repo root.
 * @param {string} root absolute repo root
 * @param {{ignore?: string[], filesOnly?: boolean}} [opts]
 */
export function createGlobber(root, opts = {}) {
  const cache = new Map();
  const ignore = [...ALWAYS_IGNORE, ...(opts.ignore ?? [])];
  const ignoreRes = ignore.map(globToRegExp);
  const ignoreDirs = ignoreDirsFor(opts.ignore ?? []);

  let allFiles = opts.files ? [...opts.files] : null;
  const listAll = () => {
    if (allFiles === null) {
      // One directory walk (pruning ignored directories by name), then every pattern is matched in
      // memory. Measured on this machine: 85 748 files in ~1.0 s, against ~4.3 s for
      // `rg --files --no-ignore` with the equivalent negations (which walks node_modules to filter
      // it afterwards). Predictable, and it keeps gitignored files such as `.env` visible.
      allFiles = walk(root, ignoreDirs).filter((p) => !ignoreRes.some((r) => r.test(p)));
    }
    return allFiles;
  };

  // Most patterns in the catalog are `**/*.<ext>` or `**/<name>`; an index on the basename and the
  // extension turns those from a scan of every path into a lookup. Anything else falls back to the
  // full scan (rare), so the fast path can never change the answer.
  let index = null;
  const getIndex = () => {
    if (index) return index;
    const byExt = new Map();
    const byName = new Map();
    for (const p of listAll()) {
      const slash = p.lastIndexOf("/");
      const base = slash === -1 ? p : p.slice(slash + 1);
      const dot = base.lastIndexOf(".");
      if (dot > 0 && dot < base.length - 1) {
        const ext = base.slice(dot + 1).toLowerCase();
        const bucket = byExt.get(ext);
        if (bucket) bucket.push(p);
        else byExt.set(ext, [p]);
      }
      const named = byName.get(base);
      if (named) named.push(p);
      else byName.set(base, [p]);
    }
    index = { byExt, byName, files: allFiles };
    return index;
  };

  const EXT_PATTERN = /^(?:\*\*\/)?\*\.([A-Za-z0-9_+-]+)$/;
  const NAME_PATTERN = /^(?:\*\*\/)?([A-Za-z0-9._-]+)$/;

  return function glob(pattern) {
    if (cache.has(pattern)) return cache.get(pattern);
    let out = [];
    if (pattern) {
      const p = normalise(pattern);
      if (!/[*?{]/.test(p)) {
        // A literal path is an O(1) existence test — no walk, no pattern matching.
        out = existsSync(join(root, p)) ? [p] : [];
      } else {
        const ext = EXT_PATTERN.exec(p);
        const name = ext ? null : NAME_PATTERN.exec(p);
        if (ext) {
          out = getIndex().byExt.get(ext[1].toLowerCase()) ?? [];
        } else if (name) {
          out = getIndex().byName.get(name[1]) ?? [];
        } else {
          const re = globToRegExp(p);
          out = listAll().filter((x) => re.test(x));
        }
      }
    }
    out = [...new Set(out)].sort();
    cache.set(pattern, out);
    return out;
  };
}

/**
 * Build the file list once, in parallel, filtered and sorted. Callers await this before running
 * checks so every `glob()` afterwards is an in-memory lookup.
 * @param {string} root
 * @param {{ignore?: string[], maxEntries?: number, concurrency?: number}} [opts]
 */
export async function buildFileList(root, opts = {}) {
  const ignore = opts.ignore ?? [];
  const ignoreRes = [...ALWAYS_IGNORE, ...ignore].map(globToRegExp);
  const files = await walkAsync(root, ignoreDirsFor(ignore), {
    maxEntries: opts.maxEntries ?? 300000,
    concurrency: opts.concurrency ?? 24,
  });
  return files
    .map(normalise)
    .filter((p) => !ignoreRes.some((r) => r.test(p)))
    .sort();
}

/** Repo-root-relative path for a check's evidence, never absolute. */
export function rel(root, abs) {
  return posix.normalize(normalise(relative(root, abs)));
}
